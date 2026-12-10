# Security

## Accounts and authorization

Password authentication uses bcrypt and a signed seven-day JWT in an HTTP-only cookie. Passwords created through registration or change must contain at least eight characters and fit within bcrypt's 72-byte UTF-8 limit. One account is active per browser session. Google sign-in is deferred. The live password routes are registered in the [user router](../backend/routers/users.py).

Logout clears the browser cookie. A copied token can remain valid until expiry, including after a password change. Deletion invalidates that account's tokens because `get_current_user()` checks that the account still exists. Rotating the signing secret invalidates existing sessions across the environment.

The backend derives the owner from the authenticated account and checks ownership in item, tag, link, and container queries. Linked endpoints must exist, belong to the same user, and be distinct. Canonical typed endpoint ordering prevents duplicate bidirectional links. [Authentication dependency](../backend/core/security.py) ? [Data integrity](architecture.md#data-integrity-and-retries)

## Browser and direct API requests

The session cookie uses `SameSite=Lax`. Set exact browser origins and enable secure cookies on HTTPS. Production serves frontend and API on the same origin. The local frontend and API should use matching hostnames. [Authentication configuration](configuration.md#api-and-authentication)

The API checks the browser origin on write requests, including password login and logout. For direct clients that send neither `Origin` nor `Referer`, add `X-StudyDesk-Request: 1` to `POST`, `PUT`, `PATCH` and `DELETE` requests. When using the local Swagger UI to send requests, add its origin, such as `http://localhost:8000`, to `FRONTEND_ORIGINS`. Send the username and password as form fields for login. Registration, password changes and account deletion use JSON.

```text
curl.exe -X POST -H "X-StudyDesk-Request: 1" http://localhost:8000/auth/logout
```

## Rate limiting

Login gives each username a burst of 5 attempts and refills one attempt every 15 seconds. The limiter trims surrounding whitespace for its key and preserves case. Sign-in still requires the exact username. Existing and unknown usernames use the same throttling policy, and failed logins receive the same `401` message. Dummy bcrypt work reduces timing differences when a usable password hash is unavailable. Password changes and account deletion each allow 5 attempts per 5 minutes per authenticated account.

The username store holds up to 4,096 digests and can reuse an entry after its budget refills. A `429` includes `Retry-After` in whole seconds. A full password-work pool returns `Retry-After: 1`.

Signup remains open. Ordinary duplicate checks consume the submission budget and return `409` when signup admission is available. The creation budget is charged when hashing starts, even if the insert later fails. Automated clients can use the global login or signup quota, and callers targeting one username can take its replenished attempts. Rejected per-username requests do not extend the wait. Review auth `429` counts in the web access logs and API CPU during normal use and classroom onboarding before tuning.

Use the [authentication tuning table](configuration.md#authentication-tuning) for process-wide settings. StudyDesk runs one API worker. The production proxy clears the forwarding headers used by Uvicorn, and proxy address trust remains disabled. [Network isolation and proxy trust](deployment.md#network-isolation-and-proxy-trust)

## File and text handling

The API checks file size and content for supported types, sanitizes the display filename, and stores binary content under a server-managed name. Uploads use bounded capacity and validation resources. Preview and download require ownership. PDF preview opens on the authenticated API origin. The preview response restricts framing and uses the browser's native PDF viewer. [Files](features/files.md) ? [File resource limits](configuration.md#file-storage)

Pydantic models enforce request constraints and validate IDs, enum values, lengths, and cross-field rules where defined. React renders submitted titles and descriptions as text. Notes render Markdown through `react-markdown` without enabling raw HTML rendering. The MongoDB validator examples are a design proposal. [Note renderer](../frontend/src/components/notes/NoteUpdateModal.jsx) ? [Draft database validators](design/draft-database-validators.md)
