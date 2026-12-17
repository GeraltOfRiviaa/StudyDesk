# Local development

Run commands from the repository root unless a section specifies another directory. Start with the [quickstart](../README.md#getting-started). See [configuration](configuration.md) for variable defaults and [testing](testing.md) for verification commands.

## Compose Watch

Use Docker Desktop in Linux container mode with Compose 2.24 or newer. Copy `.env.example` to `.env.local` and set a fresh `JWT_SECRET`. Compose supplies the local MongoDB connection and uploads mount. To override the browser-facing API URL, copy `frontend/.env.example` to `frontend/.env.local` and set `VITE_API_URL`.

## Start

```
docker compose -f docker-compose.dev.yml watch
```
This builds, starts all services and keeps running in the terminal (stop it with `Ctrl+C`).

Watch handles file changes automatically.

- Edits in `backend/` and `frontend/` are synced into the containers (uvicorn `--reload` and Vite HMR do the live reload).
- Changes to `backend/requirements.txt`, `frontend/package.json`, or `frontend/package-lock.json` trigger an automatic rebuild.
- After changing a Dockerfile or the compose file, stop and run the command again with `up --build --watch` once.
- Compose reads `frontend/.env.local` into the web service at startup. After changing it, stop Watch, run `docker compose -f docker-compose.dev.yml up -d --force-recreate web`, and restart Watch. The file is excluded from image builds and file sync.

## Stop

```
docker compose -f docker-compose.dev.yml down
```
MongoDB data is kept in the `studydesk` volume. File storage uses a separate `studydesk_uploads` volume. `down -v` deletes both volumes.

## Services

| Service  | URL                                    |
|----------|----------------------------------------|
| Frontend | http://localhost:5173                  |
| API      | http://localhost:8000                  |
| API docs | http://localhost:8000/docs             |
| MongoDB  | `mongodb://localhost:27018` (Compass)  |

The API also exposes its [OpenAPI schema](http://localhost:8000/openapi.json).

## Host tools and direct development

Python 3.12 matches the backend container. For editor support or direct backend tooling, create a virtual environment from `backend` using `python -m venv .venv`. Activate it with `.venv\Scripts\Activate.ps1` in PowerShell or `source .venv/bin/activate` in Bash, then run `pip install -r requirements.txt`. A direct API launch needs `MONGO_URL` and an existing writable uploads directory outside the source tree. [File storage settings](configuration.md#file-storage)

The frontend container uses Node.js 22. From `frontend`, run `npm ci` and `npm run dev` for host development against an available API. The Vite fallback is `http://localhost:8000`. `VITE_API_URL` can point to another host and is required for `npm run build`. [Frontend configuration](configuration.md#frontend)

## Codespaces

For Codespaces, forward ports 5173 and 8000. Copy the forwarded API HTTPS URL into `frontend/.env.local`, add the exact forwarded frontend HTTPS origin to `FRONTEND_ORIGINS`, and set `AUTH_COOKIE_SECURE=true`. If GitHub prompts for access to a private forwarded port, open its URL and authenticate through GitHub before testing StudyDesk. If Vite rejects the forwarded host, set `__VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS` in the frontend env file to that exact frontend hostname, without a scheme or port. Recreate the affected services after changing these settings.

## Migrate ownership of an existing local uploads volume

The [backend image](../backend/Dockerfile) runs as UID/GID `10001:10001`. An older Docker uploads volume can keep its previous ownership after an image rebuild. If the API reports that `/data/uploads` is unwritable, migrate the existing named volume in place.

Stop Compose Watch first and use the same Compose project that owns the existing volume. Run these commands from the repository root in PowerShell.

```powershell
$apiContainer = docker compose -f docker-compose.dev.yml ps -a -q api
if ($LASTEXITCODE -ne 0 -or -not $apiContainer) { throw 'Existing API container not found' }
$uploadsMount = (docker inspect --format '{{json .Mounts}}' $apiContainer | ConvertFrom-Json) |
    Where-Object { $_.Destination -eq '/data/uploads' -and $_.Type -eq 'volume' }
if (-not $uploadsMount) { throw 'Existing uploads volume is not mounted at /data/uploads' }
$uploadsMount.Name

docker compose -f docker-compose.dev.yml stop api
if ($LASTEXITCODE -ne 0) { throw 'Could not stop the API' }
docker compose -f docker-compose.dev.yml run --rm --no-deps --user 0:0 --entrypoint chown api -hR 10001:10001 /data/uploads
if ($LASTEXITCODE -ne 0) { throw 'Uploads volume ownership migration failed' }
docker compose -f docker-compose.dev.yml up -d api
```

The one-off container mounts the same uploads volume and runs `chown` as root. The `-hR` flags update ownership recursively without following symlinks. After the ordinary API starts, check `docker compose -f docker-compose.dev.yml logs --tail 50 api` for successful startup reconciliation. Download an existing file and upload a small test file to verify both read and write access.

## Logs (in a second terminal)
```
docker compose -f docker-compose.dev.yml logs -f api

```

## Demo data

Set `STUDYDESK_DEMO_PASSWORD` in the project root's `.env.local`. Use a new password when creating the demo account, or supply its current password for reset or clear. The demo username is `studydesk-demo`.

Compose loads `.env.local` when it creates the API container. If you added or changed the variable after starting the stack, apply the new configuration with `docker compose -f docker-compose.dev.yml up -d --no-deps api`. The commands below inherit the container's environment. Passing `exec -e STUDYDESK_DEMO_PASSWORD` can unset the container's value for that command when the variable is missing from the calling shell.

The seed script accepts only a local HTTP port. Its CLI default is `80`, and Compose uses port `8000` inside the API container.

**Seed**
```
docker compose -f docker-compose.dev.yml exec api python seed.py --dev --api-port 8000
```
**Reset the demo workspace**
```
docker compose -f docker-compose.dev.yml exec api python seed.py --dev --api-port 8000 --reset
```
**Clear the demo workspace**
```
docker compose -f docker-compose.dev.yml exec api python seed.py --dev --api-port 8000 --clear
```

Run demo commands against the intended local instance. Reset and clear remove existing seeded data.

## Design tooling

The shadcn preset code recorded for this project is `b2C8Rr6hs`.
