import base64
import hashlib
import os
import time
import unittest
import urllib.parse
from unittest import mock

from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from jose import jwt as jose_jwt
from starlette.requests import Request

from app import oauth, oauth_routes


def _request(path: str = "/api/auth/oauth/google/start") -> Request:
    return Request({
        "type": "http",
        "http_version": "1.1",
        "method": "GET",
        "scheme": "http",
        "path": path,
        "raw_path": path.encode(),
        "query_string": b"",
        "headers": [],
        "client": ("127.0.0.1", 1234),
        "server": ("localhost", 8000),
        "root_path": "",
    })


class OAuthStateTests(unittest.TestCase):
    def test_state_round_trips_and_is_bound_to_its_provider(self):
        state, nonce = oauth.create_oauth_state("google")
        payload = oauth.verify_oauth_state(state, "google")
        self.assertEqual(payload["nonce"], nonce)
        with self.assertRaises(oauth.OAuthError):
            oauth.verify_oauth_state(state, "apple")

    def test_tampered_state_is_rejected(self):
        state, _ = oauth.create_oauth_state("apple")
        with self.assertRaises(oauth.OAuthError):
            oauth.verify_oauth_state(state + "x", "apple")
        with self.assertRaises(oauth.OAuthError):
            oauth.verify_oauth_state("not-a-jwt", "apple")

    def test_nonce_accepts_raw_hex_and_base64_sha256(self):
        nonce = "a test nonce"
        digest = hashlib.sha256(nonce.encode()).digest()
        self.assertTrue(oauth._nonce_matches(nonce, nonce))
        self.assertTrue(oauth._nonce_matches(nonce, digest.hex()))
        self.assertTrue(oauth._nonce_matches(nonce, base64.urlsafe_b64encode(digest).rstrip(b"=").decode()))
        self.assertFalse(oauth._nonce_matches(nonce, "different"))
        self.assertTrue(oauth._nonce_matches(None, "anything"))


class OAuthConfigTests(unittest.TestCase):
    def test_provider_configuration_comes_from_the_environment(self):
        with mock.patch.dict(os.environ, {
            "GOOGLE_CLIENT_ID": "google-id",
            "GOOGLE_CLIENT_SECRET": "google-secret",
            "APPLE_CLIENT_ID": "",
        }):
            self.assertTrue(oauth.provider_configured("google"))
            self.assertFalse(oauth.provider_configured("apple"))

        with mock.patch.dict(os.environ, {
            "GOOGLE_CLIENT_ID": "",
            "GOOGLE_CLIENT_SECRET": "",
            "APPLE_CLIENT_ID": "apple-service-id",
        }):
            self.assertFalse(oauth.provider_configured("google"))
            self.assertTrue(oauth.provider_configured("apple"))

    def test_frontend_redirect_uses_the_fragment(self):
        with mock.patch.dict(os.environ, {"FRONTEND_URL": "https://app.example/"}):
            url = oauth.frontend_redirect({"oauth_token": "a b", "oauth_provider": "google"})
        self.assertEqual(url, "https://app.example/#oauth_token=a+b&oauth_provider=google")

    def test_frontend_origin_falls_back_to_the_first_cors_origin(self):
        with mock.patch.dict(os.environ, {"FRONTEND_URL": "", "CORS_ORIGINS": "https://one.example, https://two.example"}):
            self.assertEqual(oauth.frontend_origin(), "https://one.example")


class OAuthEmailTests(unittest.TestCase):
    def test_google_requires_a_verified_email(self):
        self.assertEqual(
            oauth.verified_email({"email": "Person@Example.com", "email_verified": True}, "google"),
            "person@example.com",
        )
        with self.assertRaises(oauth.OAuthError):
            oauth.verified_email({"email": "person@example.com", "email_verified": False}, "google")
        with self.assertRaises(oauth.OAuthError):
            oauth.verified_email({"email_verified": True}, "google")

    def test_apple_email_is_optional_in_the_token(self):
        self.assertEqual(oauth.verified_email({"email": "relay@privaterelay.appleid.com"}, "apple"), "relay@privaterelay.appleid.com")
        with self.assertRaises(oauth.OAuthError):
            oauth.verified_email({}, "apple")


def _b64(value: int) -> str:
    raw = value.to_bytes((value.bit_length() + 7) // 8, "big")
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode()


class OIDCTokenTests(unittest.TestCase):
    """Real RSA signatures against an in-memory key set (no network)."""

    @classmethod
    def setUpClass(cls):
        cls.private_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        cls.private_pem = cls.private_key.private_bytes(
            serialization.Encoding.PEM,
            serialization.PrivateFormat.PKCS8,
            serialization.NoEncryption(),
        )
        numbers = cls.private_key.public_key().public_numbers()
        cls.jwk = {"kty": "RSA", "n": _b64(numbers.n), "e": _b64(numbers.e), "kid": "test-kid", "alg": "RS256"}

        cls.other_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        cls.other_pem = cls.other_key.private_bytes(
            serialization.Encoding.PEM,
            serialization.PrivateFormat.PKCS8,
            serialization.NoEncryption(),
        )

    def _token(self, **overrides):
        claims = {
            "iss": "https://accounts.google.com",
            "aud": "client-id",
            "sub": "subject-1",
            "email": "person@example.com",
            "email_verified": True,
            "nonce": "nonce-value",
            "iat": int(time.time()),
            "exp": int(time.time()) + 300,
        }
        claims.update(overrides)
        return jose_jwt.encode(claims, self.private_pem, algorithm="RS256", headers={"kid": "test-kid"})

    def _verify(self, token, *, nonce="nonce-value", audience="client-id"):
        with mock.patch.object(oauth, "_fetch_jwks", return_value=[self.jwk]):
            return oauth.verify_oidc_id_token(
                token,
                issuers=oauth.GOOGLE_ISSUERS,
                audience=audience,
                jwks_url="https://example.invalid/keys",
                nonce=nonce,
            )

    def test_valid_token_returns_its_claims(self):
        claims = self._verify(self._token())
        self.assertEqual(claims["sub"], "subject-1")

    def test_wrong_audience_is_rejected(self):
        with self.assertRaises(oauth.OAuthError):
            self._verify(self._token(), audience="another-client")

    def test_wrong_issuer_is_rejected(self):
        with mock.patch.object(oauth, "_fetch_jwks", return_value=[self.jwk]):
            with self.assertRaises(oauth.OAuthError):
                oauth.verify_oidc_id_token(
                    self._token(iss="https://evil.example"),
                    issuers=oauth.GOOGLE_ISSUERS,
                    audience="client-id",
                    jwks_url="https://example.invalid/keys",
                )

    def test_nonce_mismatch_is_rejected(self):
        with self.assertRaises(oauth.OAuthError):
            self._verify(self._token(), nonce="different-nonce")

    def test_expired_token_is_rejected(self):
        with self.assertRaises(oauth.OAuthError):
            self._verify(self._token(exp=int(time.time()) - 5))

    def test_token_signed_by_another_key_is_rejected(self):
        forged = jose_jwt.encode(
            {"iss": "https://accounts.google.com", "aud": "client-id", "sub": "x", "exp": int(time.time()) + 300},
            self.other_pem,
            algorithm="RS256",
            headers={"kid": "test-kid"},
        )
        with self.assertRaises(oauth.OAuthError):
            self._verify(forged)


class OAuthRouteTests(unittest.TestCase):
    def test_unconfigured_provider_redirects_with_an_honest_error(self):
        with mock.patch.dict(os.environ, {"GOOGLE_CLIENT_ID": "", "GOOGLE_CLIENT_SECRET": ""}):
            response = oauth_routes.oauth_start("google", _request())
        self.assertEqual(response.status_code, 303)
        self.assertIn("#oauth_error=", response.headers["location"])

    def test_google_start_builds_a_real_authorization_url(self):
        with mock.patch.dict(os.environ, {
            "GOOGLE_CLIENT_ID": "client-id",
            "GOOGLE_CLIENT_SECRET": "secret",
            "OAUTH_REDIRECT_BASE": "https://api.example",
            "FRONTEND_URL": "https://app.example",
        }):
            response = oauth_routes.oauth_start("google", _request())

        self.assertEqual(response.status_code, 302)
        location = response.headers["location"]
        self.assertTrue(location.startswith("https://accounts.google.com/o/oauth2/v2/auth?"))
        query = urllib.parse.parse_qs(urllib.parse.urlsplit(location).query)
        self.assertEqual(query["client_id"], ["client-id"])
        self.assertEqual(query["redirect_uri"], ["https://api.example/api/auth/oauth/google/callback"])
        self.assertEqual(query["response_type"], ["code"])
        self.assertIn("openid", query["scope"][0])
        self.assertTrue(query["state"][0])
        self.assertTrue(query["nonce"][0])

    def test_apple_start_uses_form_post(self):
        with mock.patch.dict(os.environ, {
            "APPLE_CLIENT_ID": "service-id",
            "OAUTH_REDIRECT_BASE": "https://api.example",
        }):
            response = oauth_routes.oauth_start("apple", _request("/api/auth/oauth/apple/start"))

        self.assertEqual(response.status_code, 302)
        location = response.headers["location"]
        self.assertTrue(location.startswith("https://appleid.apple.com/auth/authorize?"))
        query = urllib.parse.parse_qs(urllib.parse.urlsplit(location).query)
        self.assertEqual(query["client_id"], ["service-id"])
        self.assertEqual(query["response_mode"], ["form_post"])
        self.assertEqual(query["response_type"], ["code id_token"])

    def test_unknown_provider_is_a_404(self):
        with self.assertRaises(Exception) as caught:
            oauth_routes.oauth_start("github", _request())
        self.assertEqual(getattr(caught.exception, "status_code", None), 404)

    def test_oauth_routes_are_registered_on_the_app(self):
        from app.main import app

        paths = {getattr(route, "path", "") for route in app.routes}
        for path in (
            "/api/auth/oauth/providers",
            "/api/auth/oauth/{provider}/start",
            "/api/auth/oauth/google/callback",
            "/api/auth/oauth/apple/callback",
        ):
            self.assertIn(path, paths)
