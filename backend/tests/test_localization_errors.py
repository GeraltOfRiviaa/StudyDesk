import unittest

from fastapi import FastAPI, Response
from fastapi.exceptions import RequestValidationError
from fastapi.testclient import TestClient
from pydantic import BaseModel, ConfigDict, Field

from core.api_errors import ApiError, api_error_response, request_validation_response
from models.types import Password


class RequestData(BaseModel):
    model_config = ConfigDict(extra="forbid")
    title: str = Field(max_length=5)
    password: Password


class LocalizationErrorsTests(unittest.TestCase):
    def setUp(self):
        app = FastAPI()
        app.add_exception_handler(ApiError, api_error_response)
        app.add_exception_handler(RequestValidationError, request_validation_response)

        @app.post("/validate")
        def validate(_data: RequestData):
            return Response(status_code=204)

        @app.get("/limited")
        def limited():
            raise ApiError(
                429, "Too many attempts. Try again later.", headers={"Retry-After": "15"}, code="rate_limited",
            )

        self.client = TestClient(app)
        self.addCleanup(self.client.close)

    def test_api_error_keeps_status_description_and_retry_header(self):
        response = self.client.get("/limited")
        self.assertEqual(response.status_code, 429)
        self.assertEqual(response.headers["retry-after"], "15")
        self.assertEqual(response.json(), {
            "code": "rate_limited", "detail": "Too many attempts. Try again later.",
        })

    def test_request_validation_keeps_codes_and_limits_without_echoing_input(self):
        long_password = "secret" * 25
        response = self.client.post("/validate", json={
            "title": "test title", "password": long_password, "private-field": "private-value",
        })
        self.assertEqual(response.status_code, 422)
        self.assertNotIn(long_password, response.text)
        self.assertNotIn("private-field", response.text)
        self.assertNotIn("private-value", response.text)
        issues = response.json()["detail"]
        self.assertEqual([(issue["type"], issue["loc"]) for issue in issues], [
            ("string_too_long", ["body", "title"]),
            ("password_bytes", ["body", "password"]),
            ("extra_forbidden", ["body"]),
        ])
        self.assertEqual(issues[0]["ctx"], {"max_length": 5})
        self.assertEqual(issues[1]["ctx"], {"limit": 72})
        self.assertTrue(all("input" not in issue for issue in issues))
