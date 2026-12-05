import json
import tempfile
import time
import unittest
from pathlib import Path
from types import SimpleNamespace

from fastapi import HTTPException

from app import main


class ProjectExpiryTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.original_data = main.DATA
        self.original_db = main.JOBS_DB
        self.original_jobs = dict(main.jobs)
        self.original_cancel = dict(main.cancel_events)

        main.DATA = self.root
        main.JOBS_DB = self.root / "jobs.db"
        main.init_jobs_db()
        with main.lock:
            main.jobs.clear()
            main.cancel_events.clear()

    def tearDown(self):
        with main.lock:
            main.jobs.clear()
            main.jobs.update(self.original_jobs)
            main.cancel_events.clear()
            main.cancel_events.update(self.original_cancel)
        main.DATA = self.original_data
        main.JOBS_DB = self.original_db
        self.temp.cleanup()

    def make_project(self, job_id, **overrides):
        folder = self.root / job_id
        folder.mkdir(parents=True, exist_ok=True)
        (folder / "source.mp4").write_bytes(b"video")
        (folder / "clip-1.mp4").write_bytes(b"clip")
        job = {
            "id": job_id,
            "owner_id": 1,
            "step": "done",
            "progress": 1.0,
            "created_at": time.time(),
            "expires_at": time.time() - 1,
        }
        job.update(overrides)
        with main.lock:
            main.jobs[job_id] = job
        main.save_job(job)
        return job, folder

    def stored_ids(self):
        with main._jobs_connection() as conn:
            return {row[0] for row in conn.execute("SELECT id FROM jobs")}

    def test_the_deadline_is_set_once_and_never_extended(self):
        job = {"id": "one", "owner_id": 1, "step": "done"}
        main.stamp_project_expiry(job, finished_at=1000.0)
        self.assertEqual(job["completed_at"], 1000.0)
        self.assertEqual(job["expires_at"], 1000.0 + main.PROJECT_TTL_SECONDS)

        main.stamp_project_expiry(job, finished_at=5000.0)
        self.assertEqual(job["expires_at"], 1000.0 + main.PROJECT_TTL_SECONDS)

    def test_an_expired_project_is_removed_from_memory_disk_and_database(self):
        _job, folder = self.make_project("expired")

        removed = main.cleanup_expired_projects()

        self.assertEqual(removed, ["expired"])
        self.assertFalse(folder.exists())
        with main.lock:
            self.assertNotIn("expired", main.jobs)
        self.assertNotIn("expired", self.stored_ids())

    def test_a_project_that_has_not_expired_is_kept(self):
        _job, folder = self.make_project("fresh", expires_at=time.time() + 600)

        self.assertEqual(main.cleanup_expired_projects(), [])
        self.assertTrue(folder.exists())

    def test_a_job_that_is_still_processing_is_never_deleted(self):
        # Even a stale deadline must not remove a job that is still working.
        _job, folder = self.make_project(
            "working", step="render", progress=0.4, expires_at=time.time() - 999
        )

        self.assertEqual(main.cleanup_expired_projects(), [])
        self.assertTrue(folder.exists())
        self.assertIn("working", self.stored_ids())

    def test_a_running_caption_render_defers_deletion_to_the_next_pass(self):
        _job, folder = self.make_project(
            "busy",
            caption_renders={"clip-1.mp4": {"status": "running"}},
        )

        self.assertEqual(main.cleanup_expired_projects(), [])
        self.assertTrue(folder.exists())
        self.assertTrue(main._cancel_event("busy").is_set())

        with main.lock:
            main.jobs["busy"]["caption_renders"]["clip-1.mp4"]["status"] = "done"
        self.assertEqual(main.cleanup_expired_projects(), ["busy"])
        self.assertFalse(folder.exists())

    def test_the_expiry_pass_is_wired_to_app_startup_and_shutdown(self):
        self.assertIn(main.start_project_expiry, main.app.router.on_startup)
        self.assertIn(main.stop_project_expiry, main.app.router.on_shutdown)

    def test_the_background_pass_deletes_without_a_request(self):
        interval = main.PROJECT_CLEANUP_INTERVAL_SECONDS
        main.PROJECT_CLEANUP_INTERVAL_SECONDS = 0.05
        try:
            main.start_project_expiry()
            _job, folder = self.make_project("threaded")
            deadline = time.time() + 2
            while time.time() < deadline and (
                folder.exists() or "threaded" in self.stored_ids()
            ):
                time.sleep(0.02)
            self.assertFalse(folder.exists())
            self.assertNotIn("threaded", self.stored_ids())
        finally:
            main.stop_project_expiry()
            main.PROJECT_CLEANUP_INTERVAL_SECONDS = interval

    def test_the_deadline_survives_a_restart(self):
        job, folder = self.make_project("restart", expires_at=time.time() - 5)

        # A restart loses the in-memory registry; only SQLite remains.
        with main.lock:
            main.jobs.clear()
            main.cancel_events.clear()
        main.load_jobs()

        with main.lock:
            self.assertIn("restart", main.jobs)
            self.assertAlmostEqual(
                main.jobs["restart"]["expires_at"], job["expires_at"], places=3
            )

        self.assertEqual(main.cleanup_expired_projects(), ["restart"])
        self.assertFalse(folder.exists())
        self.assertNotIn("restart", self.stored_ids())

    def test_an_old_completed_job_without_a_deadline_gets_one_from_its_last_update(self):
        old_job = {
            "id": "legacy",
            "owner_id": 1,
            "step": "done",
            "progress": 1.0,
            "created_at": time.time() - 7200,
        }
        folder = self.root / "legacy"
        folder.mkdir()
        updated_at = time.time() - main.PROJECT_TTL_SECONDS - 30
        with main._jobs_connection() as conn:
            conn.execute(
                "INSERT INTO jobs (id, owner_id, data, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
                ("legacy", 1, json.dumps(old_job), updated_at, updated_at),
            )

        main.load_jobs()
        with main.lock:
            self.assertAlmostEqual(
                main.jobs["legacy"]["expires_at"],
                updated_at + main.PROJECT_TTL_SECONDS,
                places=3,
            )
        self.assertEqual(main.cleanup_expired_projects(), ["legacy"])
        self.assertFalse(folder.exists())

    def test_one_user_cannot_see_or_delete_another_users_project(self):
        _own, own_folder = self.make_project(
            "mine", owner_id=1, expires_at=time.time() + 600
        )
        _other, other_folder = self.make_project(
            "theirs", owner_id=2, expires_at=time.time() + 600
        )
        user = SimpleNamespace(id=1)

        listed = main.list_jobs(current_user=user)["jobs"]
        self.assertEqual([item["id"] for item in listed], ["mine"])

        with self.assertRaises(HTTPException) as caught:
            main._owned_job("theirs", user.id)
        self.assertEqual(caught.exception.status_code, 404)

        with self.assertRaises(HTTPException) as caught:
            main.delete_project("theirs", current_user=user)
        self.assertEqual(caught.exception.status_code, 404)
        self.assertTrue(other_folder.exists())
        self.assertIn("theirs", self.stored_ids())

        result = main.delete_project("mine", current_user=user)
        self.assertEqual(result["status"], "deleted")
        self.assertFalse(own_folder.exists())
        self.assertNotIn("mine", self.stored_ids())

    def test_expired_projects_are_hidden_from_the_list_before_cleanup_runs(self):
        self.make_project("hidden", expires_at=time.time() - 1)

        listed = main.list_jobs(current_user=SimpleNamespace(id=1))["jobs"]

        self.assertEqual(listed, [])


if __name__ == "__main__":
    unittest.main()
