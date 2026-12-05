"""Free/Pro plan rules, Paddle webhooks, ad grants and API enforcement."""

import hashlib
import hmac
import json
import os
import tempfile
import time
import unittest
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

from fastapi import HTTPException
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app import ads, billing, main
from app.auth import Base, User
from app.captions import CAPTION_STYLES


def _iso(seconds_from_now: float) -> str:
    return datetime.fromtimestamp(
        time.time() + seconds_from_now, timezone.utc
    ).isoformat().replace("+00:00", "Z")


def _signed(body: bytes, secret: str = "whsec_test", timestamp: int | None = None) -> str:
    stamp = int(time.time() if timestamp is None else timestamp)
    digest = hmac.new(
        secret.encode(), f"{stamp}:".encode() + body, hashlib.sha256
    ).hexdigest()
    return f"ts={stamp};h1={digest}"


class DbTestCase(unittest.TestCase):
    def setUp(self):
        self.engine = create_engine(
            "sqlite://",
            connect_args={"check_same_thread": False},
            poolclass=StaticPool,
        )
        Base.metadata.create_all(self.engine)
        self.Session = sessionmaker(bind=self.engine)
        self.db = self.Session()
        self.user = User(email="person@example.com", hashed_password="x", is_active=True)
        self.db.add(self.user)
        self.db.commit()
        self.db.refresh(self.user)
        billing.invalidate_plan_cache()

    def tearDown(self):
        self.db.close()
        self.engine.dispose()
        billing.invalidate_plan_cache()

    def subscribe(self, status="active", ends_in=3600, user_id=None):
        row = billing.Subscription(
            user_id=self.user.id if user_id is None else user_id,
            plan=billing.PRO,
            status=status,
            paddle_customer_id="ctm_test",
            paddle_subscription_id="sub_test",
            price_id="pri_test",
            current_period_end=time.time() + ends_in,
            cancel_at_period_end=False,
            updated_at=time.time(),
        )
        self.db.add(row)
        self.db.commit()
        billing.invalidate_plan_cache()
        return row

    def subscription_event(
        self,
        event_id="evt_1",
        event_type="subscription.updated",
        status="active",
        ends_in=3600,
        user_id=None,
    ):
        return {
            "event_id": event_id,
            "event_type": event_type,
            "data": {
                "id": "sub_test",
                "customer_id": "ctm_test",
                "status": status,
                "custom_data": {"user_id": str(self.user.id if user_id is None else user_id)},
                "current_billing_period": {"ends_at": _iso(ends_in)},
                "items": [{"price_id": "pri_test"}],
            },
        }


class PlanRuleTests(DbTestCase):
    def test_clip_choices_match_the_product(self):
        self.assertEqual(billing.FREE_MAX_CLIPS, (3, 5))
        self.assertEqual(billing.PRO_MAX_CLIPS, (3, 5, 8, 10))

    def test_free_caption_styles_are_the_three_named_templates(self):
        self.assertEqual(
            billing.FREE_CAPTION_STYLES, ("hormozi", "creator-pop", "tiktok-hype")
        )
        for style in billing.FREE_CAPTION_STYLES:
            self.assertIn(style, CAPTION_STYLES)

    def test_no_subscription_is_free(self):
        self.assertEqual(billing.plan_for(self.db, self.user.id), billing.FREE)

    def test_active_subscription_is_pro(self):
        self.subscribe("active", 3600)
        self.assertEqual(billing.plan_for(self.db, self.user.id), billing.PRO)

    def test_expired_active_period_is_free_without_a_webhook(self):
        self.subscribe("active", -10)
        self.assertEqual(billing.plan_for(self.db, self.user.id), billing.FREE)

    def test_cancelled_subscription_keeps_pro_until_the_period_ends(self):
        row = self.subscribe("canceled", 3600)
        self.assertEqual(billing.plan_for(self.db, self.user.id), billing.PRO)
        row.current_period_end = time.time() - 1
        self.db.commit()
        self.assertEqual(billing.plan_for(self.db, self.user.id), billing.FREE)

    def test_failed_payment_has_a_grace_period_then_returns_free(self):
        row = self.subscribe("past_due", -60)
        self.assertEqual(billing.plan_for(self.db, self.user.id), billing.PRO)
        row.current_period_end = time.time() - billing.PAST_DUE_GRACE_SECONDS - 60
        self.db.commit()
        self.assertEqual(billing.plan_for(self.db, self.user.id), billing.FREE)

    def test_paused_subscription_is_free(self):
        self.subscribe("paused", 3600)
        self.assertEqual(billing.plan_for(self.db, self.user.id), billing.FREE)


class WebhookTests(DbTestCase):
    def test_signature_accepts_the_real_body_and_rejects_tampering(self):
        body = b'{"event_id":"evt","event_type":"subscription.updated"}'
        header = _signed(body)
        self.assertTrue(billing.verify_webhook_signature(body, header, "whsec_test"))
        self.assertFalse(billing.verify_webhook_signature(body + b" ", header, "whsec_test"))
        self.assertFalse(billing.verify_webhook_signature(body, header, "other_secret"))
        self.assertFalse(billing.verify_webhook_signature(body, "ts=1", "whsec_test"))

    def test_an_old_signature_is_rejected(self):
        body = b"{}"
        old = int(time.time()) - billing.WEBHOOK_TOLERANCE_SECONDS - 60
        header = _signed(body, timestamp=old)
        self.assertFalse(billing.verify_webhook_signature(body, header, "whsec_test"))

    def test_a_verified_event_activates_pro_once(self):
        event = self.subscription_event()
        self.assertTrue(billing.apply_paddle_event(self.db, event))
        self.assertEqual(billing.plan_for(self.db, self.user.id), billing.PRO)
        self.assertEqual(self.db.query(billing.PaddleEvent).count(), 1)

        self.assertFalse(billing.apply_paddle_event(self.db, event))
        self.assertEqual(self.db.query(billing.PaddleEvent).count(), 1)

    def test_an_event_for_an_unknown_account_creates_no_access(self):
        event = self.subscription_event(user_id=9999)
        self.assertTrue(billing.apply_paddle_event(self.db, event))
        self.assertIsNone(billing.subscription_for(self.db, 9999))
        self.assertEqual(billing.plan_for(self.db, self.user.id), billing.FREE)

    def test_cancellation_webhook_ends_access_at_the_period_end(self):
        self.assertTrue(billing.apply_paddle_event(
            self.db,
            self.subscription_event(event_id="evt_cancel", status="canceled", ends_in=3600),
        ))
        self.assertEqual(billing.plan_for(self.db, self.user.id), billing.PRO)
        row = billing.subscription_for(self.db, self.user.id)
        row.current_period_end = time.time() - 1
        self.db.commit()
        self.assertEqual(billing.plan_for(self.db, self.user.id), billing.FREE)

    def test_failed_payment_marks_the_subscription_past_due(self):
        self.subscribe("active", 3600)
        event = {
            "event_id": "evt_fail",
            "event_type": "transaction.payment_failed",
            "data": {"subscription_id": "sub_test", "customer_id": "ctm_test"},
        }
        self.assertTrue(billing.apply_paddle_event(self.db, event))
        self.assertEqual(
            billing.subscription_for(self.db, self.user.id).status, "past_due"
        )

    def test_checkout_never_grants_pro_before_the_webhook(self):
        env = {
            "PADDLE_API_KEY": "pdl_test_key",
            "PADDLE_PRICE_ID": "pri_test",
            "PADDLE_ENVIRONMENT": "sandbox",
        }
        with mock.patch.dict(os.environ, env), mock.patch.object(
            billing, "paddle_request", return_value={"data": {"id": "txn_123"}}
        ) as request:
            result = billing.create_checkout_transaction(
                self.db, self.user.id, self.user.email
            )
        self.assertEqual(result["transactionId"], "txn_123")
        payload = request.call_args.args[2]
        self.assertEqual(payload["items"][0]["price_id"], "pri_test")
        self.assertEqual(payload["custom_data"]["user_id"], str(self.user.id))
        self.assertEqual(billing.plan_for(self.db, self.user.id), billing.FREE)


class AdGrantTests(DbTestCase):
    def setUp(self):
        super().setUp()
        self.env = mock.patch.dict(os.environ, {
            "REWARDED_AD_PROVIDER": "google-ima",
            "REWARDED_AD_SSV_SECRET": "ssv-secret",
        })
        self.env.start()

    def tearDown(self):
        self.env.stop()
        super().tearDown()

    def rewarded_session(self, clip="clip-1.mp4", session_id="s1"):
        session = ads.AdSession(
            id=session_id,
            user_id=self.user.id,
            job_id="job-1",
            clip_name=clip,
            status="rewarded",
            created_at=time.time(),
            expires_at=time.time() + 600,
            rewarded_at=time.time(),
        )
        self.db.add(session)
        self.db.commit()
        return session

    def test_callback_requires_the_shared_key_and_the_session_token(self):
        created = ads.create_session(self.db, self.user.id, "job-1", "clip-1.mp4")
        self.assertTrue(created["configured"])
        self.assertFalse(ads.reward_session(
            self.db, created["sessionId"], created["token"], "wrong-key"
        ))
        self.assertFalse(ads.reward_session(
            self.db, created["sessionId"], "wrong-token", "ssv-secret"
        ))
        self.assertTrue(ads.reward_session(
            self.db, created["sessionId"], created["token"], "ssv-secret"
        ))
        self.assertEqual(
            ads.session_for(self.db, created["sessionId"], self.user.id).status,
            "rewarded",
        )

    def test_a_grant_is_consumed_once(self):
        self.rewarded_session()
        self.assertTrue(ads.consume_grant(self.db, self.user.id, "job-1", "clip-1.mp4"))
        self.assertFalse(ads.consume_grant(self.db, self.user.id, "job-1", "clip-1.mp4"))

    def test_zip_grants_are_all_or_nothing(self):
        self.rewarded_session(clip="clip-1.mp4")
        self.assertFalse(ads.consume_grants(
            self.db, self.user.id, "job-1", ["clip-1.mp4", "clip-2.mp4"]
        ))
        self.assertEqual(ads.grant_count(self.db, self.user.id, "job-1", "clip-1.mp4"), 1)

    def test_pending_or_expired_sessions_cannot_be_consumed(self):
        ads.create_session(self.db, self.user.id, "job-1", "clip-1.mp4")
        self.assertFalse(ads.consume_grant(self.db, self.user.id, "job-1", "clip-1.mp4"))
        session = self.rewarded_session(session_id="expired")
        session.expires_at = time.time() - 1
        self.db.commit()
        self.assertFalse(ads.consume_grant(self.db, self.user.id, "job-1", "clip-1.mp4"))


class ApiEnforcementTests(DbTestCase):
    def test_free_cannot_request_eight_or_ten_clips(self):
        for count in (8, 10):
            with self.assertRaises(HTTPException) as caught:
                main._enforce_job_options(self.db, self.user, count, "hormozi")
            self.assertEqual(caught.exception.status_code, 403)

    def test_free_can_request_three_or_five_clips(self):
        for count in (3, 5):
            main._enforce_job_options(self.db, self.user, count, "hormozi")

    def test_free_cannot_use_a_pro_caption_style(self):
        with self.assertRaises(HTTPException) as caught:
            main._enforce_job_options(self.db, self.user, 5, "crimson-pop")
        self.assertEqual(caught.exception.status_code, 403)
        main._enforce_job_options(self.db, self.user, 5, "none")

    def test_pro_can_use_every_choice(self):
        self.subscribe("active", 3600)
        main._enforce_job_options(self.db, self.user, 10, "crimson-pop")

    def test_free_cannot_edit_but_pro_can(self):
        with self.assertRaises(HTTPException) as caught:
            main._require_pro(self.db, self.user)
        self.assertEqual(caught.exception.status_code, 403)
        self.subscribe("active", 3600)
        main._require_pro(self.db, self.user)

    def test_project_retention_follows_the_current_plan(self):
        job = {"owner_id": self.user.id, "expires_at": 1000.0, "completed_at": 1000.0}
        with mock.patch.object(main, "owner_plan", return_value=billing.FREE):
            self.assertEqual(main.project_expiry(job), 1000.0 + main.PROJECT_TTL_SECONDS)
        with mock.patch.object(main, "owner_plan", return_value=billing.PRO):
            self.assertEqual(main.project_expiry(job), 1000.0 + main.PRO_PROJECT_TTL_SECONDS)


class DownloadEnforcementTests(DbTestCase):
    def setUp(self):
        super().setUp()
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.original_data = main.DATA
        self.original_db = main.JOBS_DB
        self.original_jobs = dict(main.jobs)
        main.DATA = self.root
        main.JOBS_DB = self.root / "jobs.db"
        main.init_jobs_db()
        with main.lock:
            main.jobs.clear()
            main.cancel_events.clear()

        self.job_id = "job-download"
        folder = self.root / self.job_id
        folder.mkdir(parents=True)
        (folder / "clip-1.mp4").write_bytes(b"clip-one")
        (folder / "clip-2.mp4").write_bytes(b"clip-two")
        job = {
            "id": self.job_id,
            "owner_id": self.user.id,
            "step": "done",
            "progress": 1.0,
            "created_at": time.time(),
            "results": [{"name": "clip-1.mp4"}, {"name": "clip-2.mp4"}],
        }
        with main.lock:
            main.jobs[self.job_id] = job
        main.save_job(job)

    def tearDown(self):
        with main.lock:
            main.jobs.clear()
            main.jobs.update(self.original_jobs)
            main.cancel_events.clear()
        main.DATA = self.original_data
        main.JOBS_DB = self.original_db
        self.temp.cleanup()
        super().tearDown()

    def grant(self, clip="clip-1.mp4", session_id="grant-1"):
        session = ads.AdSession(
            id=session_id,
            user_id=self.user.id,
            job_id=self.job_id,
            clip_name=clip,
            status="rewarded",
            created_at=time.time(),
            expires_at=time.time() + 600,
            rewarded_at=time.time(),
        )
        self.db.add(session)
        self.db.commit()

    def test_free_clip_download_needs_a_rewarded_ad(self):
        with self.assertRaises(HTTPException) as caught:
            main.get_job_clip(
                self.job_id, "clip-1.mp4", download=True,
                current_user=self.user, db=self.db,
            )
        self.assertEqual(caught.exception.status_code, 402)

        self.grant()
        response = main.get_job_clip(
            self.job_id, "clip-1.mp4", download=True,
            current_user=self.user, db=self.db,
        )
        self.assertEqual(Path(response.path).name, "clip-1.mp4")
        with self.assertRaises(HTTPException):
            main.get_job_clip(
                self.job_id, "clip-1.mp4", download=True,
                current_user=self.user, db=self.db,
            )

    def test_inline_playback_is_not_a_download(self):
        response = main.get_job_clip(
            self.job_id, "clip-1.mp4", download=False,
            current_user=self.user, db=self.db,
        )
        self.assertEqual(Path(response.path).name, "clip-1.mp4")

    def test_pro_downloads_without_ads(self):
        self.subscribe("active", 3600)
        response = main.get_job_clip(
            self.job_id, "clip-1.mp4", download=True,
            current_user=self.user, db=self.db,
        )
        self.assertEqual(Path(response.path).name, "clip-1.mp4")

    def test_free_zip_needs_one_grant_per_clip(self):
        with self.assertRaises(HTTPException) as caught:
            main.download_job(self.job_id, current_user=self.user, db=self.db)
        self.assertEqual(caught.exception.status_code, 402)

        self.grant("clip-1.mp4", "grant-1")
        with self.assertRaises(HTTPException):
            main.download_job(self.job_id, current_user=self.user, db=self.db)
        # The failed ZIP did not spend the first clip's grant.
        self.assertEqual(ads.grant_count(self.db, self.user.id, self.job_id, "clip-1.mp4"), 1)

        self.grant("clip-2.mp4", "grant-2")
        response = main.download_job(self.job_id, current_user=self.user, db=self.db)
        self.assertTrue(str(response.path).endswith("results.zip"))

    def test_pro_zip_does_not_need_ads(self):
        self.subscribe("active", 3600)
        response = main.download_job(self.job_id, current_user=self.user, db=self.db)
        self.assertTrue(str(response.path).endswith("results.zip"))


if __name__ == "__main__":
    unittest.main()
