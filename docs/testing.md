# Testing and verification

Use disposable databases, accounts, and uploads directories for integration and live verification. Commands assume the repository root unless a section names another directory.

## Backend tests

From `backend`, with `requirements.txt` installed, run:

```text
python -m unittest discover -s tests -v
```

The authentication and unit fixtures run in memory. For the full suite, run the tests in a Python 3.12 Linux container and set `STUDYDESK_INTEGRITY_MONGO_PORT` to the disposable MongoDB port reachable at `127.0.0.1` from the test process. Use a port such as `27179`. Several test fixtures reject `27017` and `27018` to guard against using an existing database.

The MongoDB tests create and remove their own test database on the disposable instance. Use the same setup to exercise indexes, cursor ordering and tie-breakers, and cross-collection cleanup. Narrow the tests with the unittest discover `-p` option from `backend`.

## Frontend tests

From `frontend`, install locked dependencies with `npm ci`. Run the checks for the affected behavior.

```text
node --test --test-concurrency=1 "tests/*.test.js"
npm run lint
npm run build
```

Set `VITE_API_URL` before building. Set `STUDYDESK_TEST_CHROME` to an installed Chromium executable for browser regressions. They use a temporary profile and a mock API. Use `node --test tests/bulkApi.test.js` for batching and partial progress, or `node --test tests/libraryPagination.test.js` for cursor recovery and selection. [Frontend configuration](configuration.md#frontend)

To run the Chromium suite against optimized assets, set `STUDYDESK_TEST_BUILD=1` and `VITE_API_URL=/fixture-api`, then run `node --test tests/reliabilityBrowser.test.js` from `frontend`. The fixture builds once in a temporary directory, runs the same mocked API, and tests lazy editor and viewer loading through their production chunks.

## Production smoke test

Use Docker Desktop in Linux container mode. The [smoke Compose file](../docker-compose.prod-smoke.yml) uses its own project, MongoDB 8.0 and named data volumes. It publishes only NGINX at `http://127.0.0.1:8080` and configures that exact origin with HTTP cookies. Generate a disposable JWT secret in the current PowerShell session:

```powershell
$env:STUDYDESK_SMOKE_JWT_SECRET = python -c "import secrets; print(secrets.token_hex(32))"
docker compose -f docker-compose.prod-smoke.yml up --build --wait --wait-timeout 660
python scripts/smoke_production.py
```

The smoke test checks HTML deep links, API routing, cookie auth, username throttling with forged forwarding headers, CSRF, uploads, downloads and PDF byte ranges through NGINX. It creates a disposable account and generates a PDF for the upload. In a browser, sign in with a separate disposable account, refresh the Library and a form page, and open a PDF preview in a new tab. To verify persistence, upload a file, run `docker compose -f docker-compose.prod-smoke.yml restart api`, and download the same file after the API is healthy. Stop the smoke stack with `docker compose -f docker-compose.prod-smoke.yml down`. Its volumes remain available for reuse.

## Live feature checks

For Dashboard release verification, open the production build in Chromium against FastAPI with disposable MongoDB and an isolated uploads root. Verify the four views, independent layouts, interrupted saves, and persistence with disposable accounts. [Dashboard V1 verification](progress/dashboard-v1.md#cp11--final-verification-and-documentation)

For live Forms verification, run the current API against a fresh MongoDB instance and temporary upload storage. Build the frontend with `VITE_API_URL` pointing to that API and add the exact frontend origin to `FRONTEND_ORIGINS`. Use disposable accounts to exercise the lifecycle through the browser and API. For a history pagination check, complete at least 101 attempts on one form to cross the frontend's 100-item fetch size. The frontend test suite and live checks cover different failure modes, so run both for a release check.

The [item modal checkpoints](progress/item-view-modes.md#cp4--final-frontend-verification) record targeted browser coverage for View and Edit modes. The [technical audit](progress/technical-audit-reconciliation.md#environment-coverage) records historical results.
