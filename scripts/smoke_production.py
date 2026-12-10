"""Exercise the local production Compose stack through its published web port."""

import json
import re
from http.client import HTTPConnection
from http.cookiejar import CookieJar
from secrets import token_hex
from urllib.error import HTTPError
from urllib.parse import urlencode
from urllib.request import HTTPCookieProcessor, HTTPRedirectHandler, Request, build_opener


ORIGIN = "http://127.0.0.1:8080"


def make_smoke_pdf():
    objects = (
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 72 72] >>",
    )
    pdf = bytearray(b"%PDF-1.4\n")
    offsets = []
    for number, body in enumerate(objects, start=1):
        offsets.append(len(pdf))
        pdf.extend(f"{number} 0 obj\n".encode() + body + b"\nendobj\n")

    # PDF comments keep the fixture valid while exercising uploads larger than 1 MiB.
    pdf.extend(b"% upload fixture padding\n" * 50_000)
    xref_offset = len(pdf)
    pdf.extend(b"xref\n0 4\n0000000000 65535 f \n")
    for offset in offsets:
        pdf.extend(f"{offset:010d} 00000 n \n".encode())
    pdf.extend(f"trailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n{xref_offset}\n%%EOF\n".encode())
    return bytes(pdf)


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


class Session:
    def __init__(self):
        self.opener = build_opener(HTTPCookieProcessor(CookieJar()), NoRedirect())

    def request(self, path, *, status=200, method="GET", body=None, headers=None):
        request = Request(ORIGIN + path, data=body, headers=headers or {}, method=method)
        try:
            response = self.opener.open(request, timeout=100)
        except HTTPError as error:
            response = error
        with response:
            assert response.status == status, f"{method} {path}: expected {status}, got {response.status}"
            return response.headers, response.read()


def check_routes(session):
    _, index = session.request("/index.html")
    asset = re.search(rb'<script[^>]+src="(/assets/[^"]+)"', index)
    assert asset, "Expected a compiled JavaScript asset in index.html"
    session.request(asset[1].decode())

    html = {"Accept": "text/html"}
    form = "/forms/000000000000000000000001"
    pages = (
        "/", "/library?sort=updated_at", "/settings/change/password", f"{form}/questions",
        f"{form}/test", f"{form}/results", f"{form}/results/000000000000000000000002",
    )
    for path in pages:
        headers, body = session.request(path, headers=html)
        assert headers.get_content_type() == "text/html" and body == index, path

    for path in ("/assets/missing.js", "/api", "/api/health/live", "/api/health/ready"):
        session.request(path, status=404, headers=html)
    headers, _ = session.request("/api/no-such-route", status=404, headers=html)
    assert headers.get_content_type() == "application/json"
    headers, _ = session.request("/api/files?limit=1", status=307)
    assert headers["Location"] == "/api/files/?limit=1", headers["Location"]
    _, schema = session.request("/api/openapi.json")
    assert json.loads(schema)["servers"][0]["url"] == "/api"


def login(session):
    username = f"smoke_{token_hex(5)}"
    password = token_hex(16)
    session.request("/api/auth/register", status=201, method="POST", headers={
        "Origin": ORIGIN, "Content-Type": "application/json",
    }, body=json.dumps({"username": username, "email": f"{username}@example.com", "password": password}).encode())
    headers, _ = session.request("/api/auth/login", method="POST", headers={
        "Origin": ORIGIN, "Content-Type": "application/x-www-form-urlencoded",
    }, body=urlencode({"username": username, "password": password}).encode())
    cookie = headers["Set-Cookie"]
    assert all(value in cookie for value in ("access_token=", "HttpOnly", "Path=/", "SameSite=lax"))
    session.request("/api/auth/logout", status=403, method="POST", headers={"Origin": "https://foreign.invalid"})
    _, body = session.request("/api/auth/user")
    assert json.loads(body)["username"] == username


def check_login_throttling(session):
    username = f"unknown_{token_hex(5)}"
    headers = {"Origin": ORIGIN, "Content-Type": "application/x-www-form-urlencoded"}

    def attempt(identifier, status, forwarded_for):
        return session.request("/api/auth/login", status=status, method="POST", headers={
            **headers, "X-Forwarded-For": forwarded_for,
        }, body=urlencode({"username": identifier, "password": "wrong-password"}).encode())

    for attempt_number in range(1, 6):
        attempt(username, 401, f"198.51.100.{attempt_number}")
    limited, _ = attempt(f" {username} ", 429, "198.51.100.6")
    assert 1 <= int(limited["Retry-After"]) <= 15
    attempt(f"other_{token_hex(5)}", 401, "198.51.100.6")


def upload_pdf(session, pdf):
    boundary = token_hex(16)
    body = (
        f'--{boundary}\r\nContent-Disposition: form-data; name="metadata"\r\n\r\n'
        f'{{"title":"Production smoke test"}}\r\n--{boundary}\r\n'
        'Content-Disposition: form-data; name="file"; filename="smoke.pdf"\r\n'
        'Content-Type: application/pdf\r\n\r\n'
    ).encode() + pdf + f"\r\n--{boundary}--\r\n".encode()
    assert len(body) > 1024 * 1024, "The fixture needs to exceed NGINX's default 1 MiB body limit"
    _, result = session.request("/api/files/", status=201, method="POST", headers={
        "Origin": ORIGIN, "Content-Type": f"multipart/form-data; boundary={boundary}",
    }, body=body)
    return f"/api/files/{json.loads(result)['id']}"


def check_file(session, path, pdf):
    headers, content = session.request(f"{path}/download")
    assert content == pdf and headers["Content-Disposition"].startswith("attachment")

    preview = f"{path}/preview"
    Session().request(preview, status=401, headers={"Range": "bytes=0-0"})
    headers, content = session.request(preview, status=206, headers={"Range": "bytes=0-0"})
    assert content == pdf[:1] and headers["Content-Range"] == f"bytes 0-0/{len(pdf)}"
    assert headers["Accept-Ranges"] == "bytes" and headers["Content-Length"] == "1"
    assert headers.get_content_type() == "application/pdf" and headers["Content-Disposition"].startswith("inline")
    assert headers["X-Frame-Options"] == "DENY" and "no-store" in headers["Cache-Control"]
    headers, _ = session.request(preview, status=416, headers={"Range": f"bytes={len(pdf)}-"})
    assert headers["Content-Range"] == f"bytes */{len(pdf)}"
    _, content = session.request(preview, headers={"Range": "bytes=0-0", "If-Range": '"unknown"'})
    assert content == pdf


def check_request_limit():
    # NGINX can reject the declared size before a client has sent the multipart body.
    connection = HTTPConnection("127.0.0.1", 8080, timeout=5)
    try:
        connection.putrequest("POST", "/api/files/")
        connection.putheader("Content-Type", "multipart/form-data; boundary=smoke")
        connection.putheader("Content-Length", str(11 * 1024 * 1024 + 1))
        connection.endheaders()
        assert connection.getresponse().status == 413
    finally:
        connection.close()


def main():
    session = Session()
    check_routes(session)
    login(session)
    check_login_throttling(session)
    pdf = make_smoke_pdf()
    check_file(session, upload_pdf(session, pdf), pdf)
    check_request_limit()
    session.request("/api/auth/logout", method="POST", headers={"Origin": ORIGIN})
    session.request("/api/auth/user", status=401)
    print("Production routes, cookie auth, login throttling, CSRF, uploads, downloads and PDF ranges passed.")


if __name__ == "__main__":
    main()
