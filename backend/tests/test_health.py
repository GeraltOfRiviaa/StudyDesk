import os
import unittest
from secrets import token_hex
from tempfile import TemporaryDirectory
from unittest.mock import AsyncMock, patch

from fastapi.testclient import TestClient
from pymongo.errors import ServerSelectionTimeoutError

with patch.dict(os.environ, {"MONGO_URL": "mongodb://127.0.0.1:1"}):
    from main import create_app


class HealthProbeTests(unittest.TestCase):
    def setUp(self):
        root = self.enterContext(TemporaryDirectory())
        self.enterContext(patch.dict(os.environ, {
            "JWT_SECRET": token_hex(32),
            "FILE_STORAGE_ROOT": os.path.realpath(root),
            "FORWARDED_ALLOW_IPS": "",
        }))
        self.enterContext(patch("main.initialize_indexes", AsyncMock()))
        self.enterContext(patch("main.FileRecoveryService.run_startup", AsyncMock()))
        self.ping = self.enterContext(patch("main.db.command", new_callable=AsyncMock))
        self.app = create_app()
        self.client = self.enterContext(TestClient(self.app))

    def test_ready_after_startup_with_mongo_and_verified_storage(self):
        response = self.client.get("/health/ready")
        self.assertEqual(response.status_code, 204)
        self.assertEqual(response.content, b"")
        self.ping.assert_awaited_once_with("ping")

    def test_liveness_stays_healthy_when_mongo_is_unavailable(self):
        self.ping.side_effect = ServerSelectionTimeoutError("internal connection details")
        self.assertEqual(self.client.get("/health/live").status_code, 204)
        self.ping.assert_not_awaited()

        response = self.client.get("/health/ready")
        self.assertEqual(response.status_code, 503)
        self.assertEqual(response.content, b"")

    def test_readiness_recovers_after_storage_returns(self):
        with patch("main.inspect_storage_identity", side_effect=FileNotFoundError):
            self.assertEqual(self.client.get("/health/ready").status_code, 503)
        with patch("main.inspect_storage_identity", return_value=(-1, -1)):
            self.assertEqual(self.client.get("/health/ready").status_code, 503)
        self.assertEqual(self.client.get("/health/ready").status_code, 204)

    def test_probe_routes_stay_out_of_openapi(self):
        paths = self.client.get("/openapi.json").json()["paths"]
        self.assertNotIn("/health/live", paths)
        self.assertNotIn("/health/ready", paths)
