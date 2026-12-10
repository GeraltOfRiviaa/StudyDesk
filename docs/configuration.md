# Configuration

Use [.env.example](../.env.example) for the API environment, [frontend/.env.example](../frontend/.env.example) for optional Vite settings, and the [production workload](../deploy/kubernetes/workloads.yaml) for deployment settings. Keep actual credentials in ignored local files or deployment Secrets.

## API and authentication

| Setting | Local Compose value | HTTPS and Codespaces |
|---|---|---|
| `JWT_SECRET` | Generate it with the command below | Generate a separate secret for each deployment |
| `FRONTEND_ORIGINS` | `http://localhost:5173,http://127.0.0.1:5173` | Set the exact public frontend origin, including its scheme and any non-default port. Separate multiple origins with commas |
| `AUTH_COOKIE_SECURE` | `false` | Set `true` |
| `FORWARDED_ALLOW_IPS` | Empty | Keep empty for the StudyDesk deployment |
| `VITE_API_URL` in `frontend/.env.local` | Defaults to `http://localhost:8000` | Set the browser-facing HTTPS API URL. For Codespaces, copy the API URL from the **Ports** panel |

| Additional API setting | Meaning |
| --- | --- |
| `MONGO_URL` | Required by the API. Local Compose sets the connection to the MongoDB service. Production reads it from a Kubernetes Secret. The application uses the `studydesk` database. |
| `CLIENT_ID`, `CLIENT_SECRET` | Reserved for the deferred Google sign-in integration. Leave them blank. |

Generate a private signing secret for each environment.

```text
python -c "import secrets; print(secrets.token_hex(32))"
```

The API requires 64 hexadecimal characters and rejects common weak patterns. Generate a fresh value for each environment. Replacing `JWT_SECRET` invalidates existing sessions. Recreate the API container after changing `.env.local` so it reads the new value.

## Frontend

Use matching hostnames for the local frontend and API. Open `http://localhost:5173` with the local fallback. If you open the frontend on `127.0.0.1`, set `VITE_API_URL=http://127.0.0.1:8000` explicitly. Keep the frontend and API on the same site from the browser’s point of view because the cookie uses `SameSite=Lax`. Vite embeds `VITE_API_URL` in production builds. Use `/api` for the same-origin production image. See [Codespaces](development.md#codespaces) for forwarded hosts and [browser and direct API requests](security.md#browser-and-direct-api-requests) for Swagger or direct clients.

## Authentication tuning

| API environment setting | Default | Meaning |
|---|---:|---|
| `AUTH_LOGIN_GLOBAL_BURST` | 12 | Maximum burst across all usernames |
| `AUTH_LOGIN_GLOBAL_REFILL_SECONDS` | 1 | Seconds to refill one global login attempt |
| `AUTH_REGISTRATION_BURST` | 30 | Maximum burst of valid signup submissions, including duplicates |
| `AUTH_REGISTRATION_REFILL_SECONDS` | 2 | Seconds to refill one signup submission |
| `AUTH_ACCOUNT_CREATION_BURST` | 40 | Maximum burst of signups that reach password hashing |
| `AUTH_ACCOUNT_CREATION_REFILL_SECONDS` | 60 | Seconds to refill one account creation attempt |
| `AUTH_PASSWORD_CONCURRENCY` | 2 | Maximum concurrent password operations for login, signup, password change, and deletion. Signup can hold one slot |

All settings accept integers from 1 through 999999999. Set overrides in the API environment, such as `.env.local` for dev Compose or the API workload environment in Kubernetes. These limits apply across one API worker. They reset at restart, and sharing the quota across multiple workers or replicas would require shared storage. See [rate-limit behavior](security.md#rate-limiting) for username limits and signup behavior.

## File storage

| Setting | Default |
|---------|---------|
| `FILE_STORAGE_ROOT` | `/data/uploads` |
| `FILE_MAX_SIZE` | `10485760` bytes (10 MiB) |
| `FILE_USER_QUOTA` | `524288000` bytes (500 MiB) |
| `FILE_GLOBAL_QUOTA` | `4294967296` bytes (4 GiB) |
| `FILE_UPLOAD_CONCURRENCY` | `4` in-flight uploads per worker |
| `FILE_VALIDATION_CONCURRENCY` | `2` validation processes per worker |
| `FILE_UPLOAD_READ_TIMEOUT_SECONDS` | `60` seconds to receive the request |
| `FILE_VALIDATION_TIMEOUT_SECONDS` | `10` seconds per validation process |
| `FILE_VALIDATION_MEMORY_BYTES` | `536870912` bytes (512 MiB) of address space per validation process |
| `FILE_DISK_HEADROOM_BYTES` | `104857600` bytes (100 MiB) of free space after an upload |
| `FILE_RECOVERY_INTERVAL_SECONDS` | `300` seconds between recovery batches |
| `FILE_RECOVERY_BATCH_SIZE` | `100` records per recovery batch |

Compose mounts the uploads volume at `/data/uploads` and sets the API's storage root to match. Watch syncs backend code to `/app`. To use a custom root with Compose, change both the volume target and the API's `FILE_STORAGE_ROOT`. Set size and quota overrides in `.env.local` and recreate the API container. The limits must be positive integers and satisfy `FILE_MAX_SIZE <= FILE_USER_QUOTA <= FILE_GLOBAL_QUOTA`.

For a direct backend launch, provision an existing absolute storage directory outside the application tree and set `FILE_STORAGE_ROOT` to it. Startup verifies that the API can write and read a temporary file there. The deployment must mount the persistent volume at the configured path.

The multipart request cap is 11 MiB including the file and envelope. Budget memory for the API, upload spools, and the configured number of validation processes. See [persistent storage and rollout](deployment.md#rancher-rollout) for deployment requirements and [Files](features/files.md) for the lifecycle.

## Tooling environment

| Setting | Used by |
| --- | --- |
| `STUDYDESK_DEMO_PASSWORD` | Local demo seed, reset, and clear. |
| `STUDYDESK_SMOKE_JWT_SECRET` | Disposable production smoke stack. |
| `STUDYDESK_INTEGRITY_MONGO_PORT` | Backend integration tests using disposable MongoDB on loopback. |
| `STUDYDESK_TEST_CHROME` | Installed Chromium executable for mock-API browser tests. |

See the [development guide](development.md#demo-data) and [testing guide](testing.md) for commands.
