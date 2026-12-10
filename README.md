# StudyDesk

## Running the project (dev, Docker Compose Watch)

### Prerequisites
- Docker Desktop with Docker Compose 2.24 or newer
- Python 3.12+ (only for editor support and generating the JWT secret)

### First-time setup
1. Clone the repo.
2. Create `.env.local` from the example. Copy the optional frontend env file if you need to override the local API URL.
```
   cp .env.example .env.local
   cp frontend/.env.example frontend/.env.local  # optional
```
3. Generate a JWT secret and paste it into `.env.local`:
```
   python -c "import secrets; print(secrets.token_hex(32))"
```
   Use the generator for every new secret and keep the generated value private. The API requires 64 hexadecimal characters and rejects common weak patterns. These checks cannot establish randomness.
   Replacing `JWT_SECRET` invalidates all previously issued sessions. Recreate the Compose API container after changing `.env.local` so it reads the new value. Users will need to sign in again.
4. (Optional, for editor autocomplete) create a local venv:
```
   cd backend
   python -m venv .venv
   .venv\Scripts\activate
   pip install -r requirements.txt
```

### Start
```
docker compose -f docker-compose.dev.yml watch
```
This builds, starts all services and keeps running in the terminal (stop it with `Ctrl+C`).

Watch handles changes automatically:
- Edits in `backend/` and `frontend/` are synced into the containers (uvicorn `--reload` and Vite HMR do the live reload).
- Changes to `backend/requirements.txt`, `frontend/package.json`, or `frontend/package-lock.json` trigger an automatic rebuild.
- After changing a Dockerfile or the compose file, stop and run the command again with `up --build --watch` once.
- Compose reads `frontend/.env.local` into the web service at startup. After changing it, stop Watch, run `docker compose -f docker-compose.dev.yml up -d --force-recreate web`, and restart Watch. The file is excluded from image builds and file sync.

### Stop
```
docker compose -f docker-compose.dev.yml down
```
MongoDB data is kept in the `studydesk` volume. File storage uses a separate `studydesk_uploads` volume. `down -v` deletes both volumes.

### Services
| Service  | URL                                    |
|----------|----------------------------------------|
| Frontend | http://localhost:5173                  |
| API      | http://localhost:8000                  |
| API docs | http://localhost:8000/docs             |
| MongoDB  | `mongodb://localhost:27018` (Compass)  |

### File storage settings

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

The Files API starts serving requests after startup reconciliation checks the MongoDB and uploads pair. Use one Linux Docker API worker with exclusive write access to the managed volume. Stop the API before replacing or restoring the paired database and volume. Restore both from the same coordinated backup. Matching collection UUIDs establish identity only. Allow RAM for the API, the incoming upload spools, and up to `FILE_VALIDATION_CONCURRENCY` validation processes. Multipart requests have a hard 11 MiB limit including the file and envelope.

#### Migrate ownership of an existing local uploads volume

The [backend image](backend/Dockerfile) runs as UID/GID `10001:10001`. An older Docker uploads volume can keep its previous ownership after an image rebuild. If the API reports that `/data/uploads` is unwritable, migrate the existing named volume in place.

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

### Files API

Files V1 supports uploads, previews, downloads, title and tag edits, links, and deletion. It currently supports PDF, PNG, and JPEG. Binary replacement, public sharing, additional formats, antivirus scanning, and multi-process operation are outside V1.

- `POST /files/` accepts a multipart binary `file` (PDF, PNG, or JPEG) and a text `metadata` field containing JSON, such as `{"title":"Slides"}`. `GET /files/` lists ready Files. `GET`, `PATCH`, and `DELETE` on `/files/{id}` read, edit title or tags, and delete an owned File.
- `GET /files/{id}/preview` streams images and PDFs inline. Open PDFs directly in a new tab on the authenticated API origin. The response restricts framing. PDF preview security relies on isolation provided by the native browser viewer. Use `GET /files/{id}/download` for an attachment when the browser cannot preview PDFs. Both routes support single byte ranges.

### Authentication settings

| Setting | Local Compose value | HTTPS and Codespaces |
|---|---|---|
| `JWT_SECRET` | Generate it with the command above | Generate a separate secret for each deployment |
| `FRONTEND_ORIGINS` | `http://localhost:5173,http://127.0.0.1:5173` | Set the exact public frontend origin, including its scheme and any non-default port. Separate multiple origins with commas |
| `AUTH_COOKIE_SECURE` | `false` | Set `true` |
| `FORWARDED_ALLOW_IPS` | Empty | Keep empty for the StudyDesk deployment |
| `VITE_API_URL` in `frontend/.env.local` | Defaults to `http://localhost:8000` | Set the browser-facing HTTPS API URL. For Codespaces, copy the API URL from the **Ports** panel |

Use matching hostnames for the local frontend and API. Open `http://localhost:5173` with the local fallback. If you open the frontend on `127.0.0.1`, set `VITE_API_URL=http://127.0.0.1:8000` explicitly. Keep the frontend and API on the same site from the browser’s point of view because the cookie uses `SameSite=Lax`.

For Codespaces, forward ports 5173 and 8000. Copy the forwarded API HTTPS URL into `frontend/.env.local`, add the exact forwarded frontend HTTPS origin to `FRONTEND_ORIGINS`, and set `AUTH_COOKIE_SECURE=true`. If GitHub prompts for access to a private forwarded port, open its URL and authenticate through GitHub before testing StudyDesk. If Vite rejects the forwarded host, set `__VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS` in the frontend env file to that exact frontend hostname, without a scheme or port. Recreate the affected services after changing these settings.

The API checks the browser origin on write requests, including password login and logout. For direct clients that send neither `Origin` nor `Referer`, add `X-StudyDesk-Request: 1` to `POST`, `PUT`, `PATCH` and `DELETE` requests. When using the local Swagger UI to send requests, add its origin, such as `http://localhost:8000`, to `FRONTEND_ORIGINS`. Send the username and password as form fields for login. Registration, password changes and account deletion use JSON.

```text
curl.exe -X POST -H "X-StudyDesk-Request: 1" http://localhost:8000/auth/logout
```

#### Authentication rate limits (CP5)

Login gives each username a burst of 5 attempts and refills one attempt every 15 seconds. The limiter trims surrounding whitespace for its key and preserves case. Sign-in still requires the exact username. Existing and unknown usernames use the same throttling policy, and failed logins receive the same `401` message. Dummy bcrypt work reduces timing differences when a usable password hash is unavailable. Password changes and account deletion each allow 5 attempts per 5 minutes per authenticated account.

| API environment setting | Default | Meaning |
|---|---:|---|
| `AUTH_LOGIN_GLOBAL_BURST` | 12 | Maximum burst across all usernames |
| `AUTH_LOGIN_GLOBAL_REFILL_SECONDS` | 1 | Seconds to refill one global login attempt |
| `AUTH_REGISTRATION_BURST` | 30 | Maximum burst of valid signup submissions, including duplicates |
| `AUTH_REGISTRATION_REFILL_SECONDS` | 2 | Seconds to refill one signup submission |
| `AUTH_ACCOUNT_CREATION_BURST` | 40 | Maximum burst of signups that reach password hashing |
| `AUTH_ACCOUNT_CREATION_REFILL_SECONDS` | 60 | Seconds to refill one account creation attempt |
| `AUTH_PASSWORD_CONCURRENCY` | 2 | Maximum concurrent password operations for login, signup, password change, and deletion. Signup can hold one slot |

All settings accept integers from 1 through 999999999. Set overrides in the API environment, such as `.env.local` for dev Compose or the API workload environment in Kubernetes. These limits apply across one API worker. They reset at restart, and sharing the quota across multiple workers or replicas would require shared storage. The username store holds up to 4,096 digests and can reuse entries once their budgets are fully replenished. A `429` response includes `Retry-After` in whole seconds. A full password-work pool returns `Retry-After: 1`.

Signup remains open. Ordinary duplicate checks consume the submission budget and return `409` when signup admission is available. The creation budget is charged when hashing starts, even if the insert later fails. Automated clients can use the global login or signup quota, and callers targeting one username can take its replenished attempts. Rejected per-username requests do not extend the wait. Review auth `429` counts in the web access logs and API CPU during normal use and classroom onboarding before tuning.

Passwords created through registration or password change must have at least eight characters and fit within bcrypt’s 72-byte UTF-8 limit. Google sign-in is postponed. The seven-day JWT is carried in an HTTP-only cookie. Logout clears the browser cookie. A copied token can still be valid until it expires, including after a password change. Deleting the account invalidates its tokens because authenticated requests check that the account exists.

### Production deployment (CP1)

Build the two production targets from their respective contexts:

```text
docker build --target prod -t studydesk-api:prod backend
docker build --target prod -t studydesk-web:prod frontend
```

The [frontend Dockerfile](frontend/Dockerfile) compiles React with `VITE_API_URL=/api` and copies the build into NGINX. The value is public and embedded at build time. The Kubernetes deployment uses the same bundle for every public domain. The [backend Dockerfile](backend/Dockerfile) runs one non-root Uvicorn worker. Supply `MONGO_URL` and `JWT_SECRET` at runtime. Environment files are excluded from both build contexts.

The browser sends API calls to the web origin, including cookies. [NGINX](frontend/nginx.conf) serves assets and HTML navigation for the routes in `frontend/src/App.jsx`. It forwards `/api/...` to `api:8000` and removes the prefix on the upstream request. Uvicorn knows the public `/api` mount, so API redirects and OpenAPI URLs retain it. FastAPI still checks the browser origin on writes and controls file ranges. NGINX streams uploads and responses with an `11 MiB` request-body cap. The school Ingress terminates HTTPS and forwards all paths, including `/api/...`, to `web:8080` over HTTP. NGINX returns relative API redirects so the browser keeps the public HTTPS origin.

#### Local production smoke test

Use Docker Desktop in Linux container mode. The [smoke Compose file](docker-compose.prod-smoke.yml) uses its own project, MongoDB 8.0 and named data volumes. It publishes only NGINX at `http://127.0.0.1:8080` and configures that exact origin with HTTP cookies. Generate a disposable JWT secret in the current PowerShell session:

```powershell
$env:STUDYDESK_SMOKE_JWT_SECRET = python -c "import secrets; print(secrets.token_hex(32))"
docker compose -f docker-compose.prod-smoke.yml up --build --wait --wait-timeout 660
python scripts/smoke_production.py
```

The smoke test checks HTML deep links, API routing, cookie auth, username throttling with forged forwarding headers, CSRF, uploads, downloads and PDF byte ranges through NGINX. It creates a disposable account and generates a PDF for the upload. In a browser, sign in with a separate disposable account, refresh the Library and a form page, and open a PDF preview in a new tab. To verify persistence, upload a file, run `docker compose -f docker-compose.prod-smoke.yml restart api`, and download the same file after the API is healthy. Stop the smoke stack with `docker compose -f docker-compose.prod-smoke.yml down`. Its volumes remain available for reuse.

#### Rancher rollout

Render the [Kubernetes bundle](deploy/kubernetes/kustomization.yaml) offline with `kubectl kustomize deploy/kubernetes`. It includes the workloads and Ingress for the existing `studydesk` namespace. For a first rollout, import `workloads.yaml` in Rancher and complete the Ceph check below before importing the rendered bundle to enable public traffic.

Both workloads use their GHCR `v1` images with `imagePullPolicy: Always`. The API reads `MONGO_URL` and `JWT_SECRET` from the existing `studydesk` Secret and mounts the 5 GiB `studydesk-uploads` PVC at `/data/uploads`. `FRONTEND_ORIGINS` is `https://studydesk.kube.sspu-opava.cz` and `AUTH_COOKIE_SECURE` is enabled. Keep `FORWARDED_ALLOW_IPS` empty and the API at one worker and one replica so auth limits apply across the deployment.

Kubelet calls `/health/live` and `/health/ready` on the API Pod. Startup allows roughly ten minutes for storage verification, index setup and reconciliation. Liveness checks that the process is responding. Readiness uses a bounded MongoDB ping and confirms that the uploads directory still has its startup identity. The web Pod checks `/index.html` independently. NGINX keeps API health probes internal.

**Ceph release gate.** Inspect the bound PVC, its StorageClass and CSI driver during rollout. The manifest requests UID/GID `10001` and `fsGroup: 10001`. Confirm the actual API Pod identity with `kubectl -n studydesk exec api-0 -- id` and directory permissions with `kubectl -n studydesk exec api-0 -- ls -ldn /data/uploads`. Wait for the first Pod to become ready before enabling traffic. Its startup calls `verify_storage()` as the runtime user, which creates, writes, reads and removes a temporary file on the mounted Ceph volume. If the mount is unwritable, startup fails. Resolve the ownership or group-write permissions with the storage administrator, then repeat the rollout check. A local Docker volume exercise cannot verify Ceph permissions.

**Single writer.** Keep the backend at one StatefulSet replica and one Uvicorn worker. Scaling above either limit or force-deleting its Pod is unsafe. A replacement could overlap with the original writer, and upload reservations, file recovery and account locks depend on exclusive access. Use graceful termination and confirm the old process has stopped before any manual recovery that could start a replacement. Take coordinated backups of MongoDB and the uploads volume. Stop the API before restoring the pair.

#### HTTPS Ingress and upload verification

The school's wildcard DNS covers `studydesk.kube.sspu-opava.cz`. The [Ingress](deploy/kubernetes/ingress.yaml) uses class `nginx` and asks cert-manager to issue a certificate via `letsencrypt-prod` and store it in `studydesk.kube.sspu-opava.cz-tls`. [Cert-manager Ingress configuration](https://cert-manager.io/docs/usage/ingress/)

The operator verified uploads through the F5 Ingress using `nginx.org/client-max-body-size: "11m"`. The cap allows the full multipart request, including the file and form overhead. The same Ingress uses `nginx.org/ssl-redirect: "true"` for HTTP-to-HTTPS redirects. [F5 NGINX annotations](https://docs.f5.com/nginx-ingress-controller/configuration/ingress-resources/advanced-configuration-with-annotations/)

1. After deployment, open `https://studydesk.kube.sspu-opava.cz` and verify the browser trusts the certificate for that hostname. Use the first command below to check that HTTP redirects to the HTTPS address. The second command should return `307` with `Location: /api/files/?limit=1`, which preserves the HTTPS origin, `/api` prefix, and query string when the browser follows it.

   ```powershell
   curl.exe -sS -D - -o NUL http://studydesk.kube.sspu-opava.cz/library
   curl.exe -sS -D - -o NUL 'https://studydesk.kube.sspu-opava.cz/api/files?limit=1'
   ```

2. Sign in through the public HTTPS site. Open browser DevTools on the **Network** tab and upload a valid PDF through the Library. Choose a PDF close to the **10 MiB** file limit (`10,485,760` bytes). Confirm `POST /api/files/` returns `201`. Record the file size in bytes and the status, then download the file and compare it with the original. The **11 MiB** request cap covers the file plus multipart fields and boundaries.
3. If the upload returns `413`, record the size and timestamp. Look for the request in the frontend NGINX access log in Rancher and compare it with any available school Ingress logs. If it never reached the web Pod, ask the school administrator to check the effective request limit for this host. If needed, test smaller valid files to record the largest size that succeeds and repeat the near-limit upload after a setting changes.

### Publish production images (CP2)

Once the [workflow](.github/workflows/publish-images.yml) is on the default branch, open **Actions → Publish StudyDesk images → Run workflow** on GitHub. Select the branch you intend to publish and enter the `version` input. It defaults to `v1` and accepts version tags such as `v1.1`, `v1.2.3`, and `v2.0.0-rc.1` (up to 128 characters). Use a new tag for each new release.

The workflow builds and smoke-tests both `linux/amd64` production images before logging in to GHCR. It pushes the same tag to `ghcr.io/geraltofriviaa/studydesk-backend` and `ghcr.io/geraltofriviaa/studydesk-frontend`. The run’s **Summary** lists the source commit, tagged images, and digest-pinned references. Both digests are required for a complete release.

The workflow uses GitHub’s built-in `GITHUB_TOKEN` and labels both images with the StudyDesk repository URL. If GHCR denies access to an existing package, open that package’s **Package settings**, confirm its linked repository, and give `GeraltOfRiviaa/StudyDesk` **Write** access under **Manage Actions access**. [GitHub package permissions](https://docs.github.com/en/packages/learn-github-packages/configuring-a-packages-access-control-and-visibility)

If the build or smoke test fails, fix the failing step before starting a new run. If publishing fails or a digest is missing, check the run logs and both package tags in GHCR. A push can finish even if the digest lookup fails. After fixing the cause, use **Re-run all jobs** on the original run to rebuild, verify, and publish both images with the original commit and tag. The rerun can replace a tag from the partial publish. Use the two digests from the completed run.

### Network isolation and proxy trust (CP4)

Apply the [NetworkPolicies](deploy/kubernetes/network-policies.yaml) separately from the workload bundle. They allow the frontend Pods to reach FastAPI on TCP 8000 and the API Pods to reach MongoDB on TCP 27017. The source labels identify Pods in the same namespace. The policies leave the frontend's incoming traffic and workload egress as configured. Pod labels continue to match when addresses change. Keep control of workload labels and Pod creation in the namespace, and verify enforcement by the cluster network plugin. Kubernetes permits traffic from a Pod's own node, including kubelet probes. [Kubernetes NetworkPolicies](https://kubernetes.io/docs/concepts/services-networking/network-policies/)

The operator confirmed both NetworkPolicies passed live verification in `studydesk`. The frontend could reach FastAPI and FastAPI could reach MongoDB. The temporary test Pod could not reach either protected destination after the policies were applied. Repeat the checks below after changing a selector or adding an allowed client.

#### Apply and verify each policy

1. In Rancher or with the commands below, confirm that the MongoDB Service selector and StatefulSet Pod template both use `workload.user.cattle.io/workloadselector=apps.statefulset-studydesk-mongodb`. Check that the selected Pods are the MongoDB Service endpoints. Check the same mapping for the `api` Service and its StatefulSet.

   ```powershell
   kubectl -n studydesk get svc mongodb -o 'jsonpath={.spec.selector}'
   kubectl -n studydesk get statefulset mongodb -o 'jsonpath={.spec.template.metadata.labels}'
   kubectl -n studydesk get endpointslice -l 'kubernetes.io/service-name=mongodb' -o wide
   kubectl -n studydesk get endpointslice -l 'kubernetes.io/service-name=api' -o wide
   ```

2. Before applying the MongoDB policy, open **Execute Shell** on the MongoDB container in Rancher. Connect to `127.0.0.1:27017` with `mongosh --host 127.0.0.1 --port 27017` and your existing authentication and TLS options. Use an interactive password prompt when the server requires a password. Run `db.adminCommand({ ping: 1 })` and confirm it returns `ok: 1`. Execute Shell opens a process inside the Pod, and a loopback connection keeps administration independent of the Service policy. Repeat this check after applying the MongoDB policy.

3. Before applying either policy, start a temporary Pod without the frontend or API label. Run the same connectivity check before and after each policy. Check each Service and each selected Pod IP from step 1. `Check-Cp4Port` prints exit code `0` for a successful TCP connection. A timeout or rejected connection after an established baseline indicates the path was blocked. A DNS error or an unavailable destination makes the result inconclusive.

   ```powershell
   kubectl -n studydesk run cp4-netcheck --restart=Never --image=python:3.12-slim --command -- sleep 900
   kubectl -n studydesk wait --for=condition=Ready pod/cp4-netcheck --timeout=90s

   function Check-Cp4Port($address, $port) {
       kubectl -n studydesk exec cp4-netcheck -- python -c 'import socket, sys; socket.create_connection((sys.argv[1], int(sys.argv[2])), 3).close()' $address $port
       '{0}:{1} exit {2}' -f $address, $port, $LASTEXITCODE
   }
   Check-Cp4Port api 8000
   Check-Cp4Port mongodb 27017
   ```

   Also call `Check-Cp4Port` with each current backend Pod IP on port `8000` and each MongoDB Pod IP on port `27017`. Use the current addresses from the EndpointSlices when repeating the check. The temporary Pod's labels must stay outside the live Service selectors.

4. Apply the API policy first. The temporary Pod should lose access to the API while the real frontend still gets `204` from the liveness endpoint. Verify the API Pod stays ready.

   ```powershell
   kubectl -n studydesk apply -f deploy/kubernetes/network-policies.yaml -l 'app.kubernetes.io/component=api'
   kubectl -n studydesk exec deployment/web -c web -- wget -S -T 5 -O /dev/null http://api:8000/health/live
   kubectl -n studydesk wait --for=condition=Ready pod/api-0 --timeout=60s
   ```

5. Apply the MongoDB policy. Repeat the checks from the temporary Pod to confirm that both protected paths are blocked. Run a fresh MongoDB ping from the API Pod to verify a new connection succeeds, and repeat the Rancher Execute Shell ping inside the MongoDB container.

   ```powershell
   kubectl -n studydesk apply -f deploy/kubernetes/network-policies.yaml -l 'app.kubernetes.io/component=mongodb'
   @'
   import os
   from pymongo import MongoClient
   from pymongo.errors import PyMongoError

   try:
       with MongoClient(os.environ["MONGO_URL"], timeoutMS=3000) as client:
           client.admin.command("ping")
   except PyMongoError:
       raise SystemExit("MongoDB ping failed")
   print("MongoDB ping OK")
   '@ | kubectl -n studydesk exec -i api-0 -c api -- python -
   ```

   Check API readiness again. Follow the [public HTTPS upload checks](#https-ingress-and-upload-verification), including login, upload and download. A PDF preview request with `Range: bytes=0-0` should return `206`.

If an allowed connection or health check fails, delete only the affected policy and recheck the path.

- For the API policy, run `kubectl -n studydesk delete networkpolicy studydesk-api-ingress`.
- For the MongoDB policy, run `kubectl -n studydesk delete networkpolicy studydesk-mongodb-ingress`.
- After verification, delete the temporary Pod with `kubectl -n studydesk delete pod cp4-netcheck --ignore-not-found`.

For future backup or monitoring access, give the dedicated workload its own label and add a separate MongoDB ingress peer on TCP 27017. For a client in another namespace, put its `namespaceSelector` and `podSelector` together in the same peer entry so both conditions must match. Give each client a MongoDB account with permissions limited to its job.

#### Investigate forwarded headers without enabling trust

The web proxy clears `X-Forwarded-For` and `X-Forwarded-Proto`. With `FORWARDED_ALLOW_IPS` empty, Uvicorn uses the socket peer. Login throttling uses the submitted username, and signup uses process-wide quotas. Other workloads share the cluster Pod CIDRs and can reach the web Service directly under the current policies. An observed forwarded value is evidence about the tested request only. [Uvicorn proxy configuration](https://github.com/Kludex/uvicorn/blob/main/docs/deployment/index.md)

For a short diagnostic window, the commands below mount a temporary copy of the running NGINX configuration. Confirm the web Deployment has no existing mount at `/etc/nginx/conf.d/default.conf`. The conditional log includes only anonymous `GET /api/auth/user` requests carrying the random probe token. It records the peer and forwarding headers as escaped JSON while leaving the HTTP response and normal routing in place. Keep the token and probe logs private. [NGINX conditional access logging](https://nginx.org/en/docs/http/ngx_http_log_module.html)

```powershell
$cp4Token = python -c 'import secrets; print(secrets.token_hex(32))'
if ($LASTEXITCODE -ne 0 -or $cp4Token -cnotmatch '^[a-f0-9]{64}$') {
    throw 'Could not generate the temporary probe token'
}
$liveConfig = (kubectl -n studydesk exec deployment/web -c web -- cat /etc/nginx/conf.d/default.conf) -join "`n"
if ($LASTEXITCODE -ne 0 -or -not $liveConfig.StartsWith('server {')) {
    throw 'Could not read the expected frontend configuration'
}

$probeLog = @'
map "$request_method|$uri|$http_x_studydesk_cp4_probe|$http_cookie|$http_authorization" $cp4_observe {
    default 0;
    "~^GET[|]/api/auth/user[|]__CP4_TOKEN__[|][|]$" 1;
}
log_format cp4_proxy escape=json '{"cp4_case":"$arg_cp4_case","peer":"$remote_addr","xff":"$http_x_forwarded_for","real_ip":"$http_x_real_ip","forwarded":"$http_forwarded","proto":"$http_x_forwarded_proto"}';
'@
$probeConfig = $probeLog.Replace('__CP4_TOKEN__', $cp4Token) + "`n" +
    $liveConfig.Replace('server {', @'
server {
    access_log /var/log/nginx/access.log combined;
    access_log /var/log/nginx/access.log cp4_proxy if=$cp4_observe;
'@)
$mountProbe = @'
spec:
  template:
    spec:
      containers:
        - name: web
          volumeMounts:
            - name: cp4-proxy-probe
              mountPath: /etc/nginx/conf.d/default.conf
              subPath: default.conf
              readOnly: true
      volumes:
        - name: cp4-proxy-probe
          secret:
            secretName: studydesk-cp4-proxy-probe
'@

$probeFile = [IO.Path]::GetTempFileName()
try {
    [IO.File]::WriteAllText($probeFile, $probeConfig)
    kubectl -n studydesk create secret generic studydesk-cp4-proxy-probe "--from-file=default.conf=$probeFile"
    if ($LASTEXITCODE -ne 0) { throw 'Could not create the temporary probe Secret' }
    [IO.File]::WriteAllText($probeFile, $mountProbe)
    kubectl -n studydesk patch deployment web --type=strategic --patch-file $probeFile
    if ($LASTEXITCODE -ne 0) { throw 'Could not mount the probe configuration' }
    kubectl -n studydesk rollout status deployment/web --timeout=90s
} finally {
    Remove-Item -LiteralPath $probeFile
}
```

Send these requests from one tester network, then repeat from a second known egress network with distinct case names. Each anonymous request should return `401`. The forged address is a reserved example address. Inspect web logs for the JSON `cp4_case` field and API logs for the same query value. Compare incoming values with the tester's egress IP and check that FastAPI continues to see a frontend Pod as the peer. Keep trust disabled. These read-only requests do not spend the login budget.

```powershell
$probeUrl = 'https://studydesk.kube.sspu-opava.cz/api/auth/user'
$probeHeader = "X-StudyDesk-CP4-Probe: $cp4Token"
curl.exe -sS -o NUL -w '%{http_code}\n' -H $probeHeader "${probeUrl}?cp4_case=baseline-a"
curl.exe -sS -o NUL -w '%{http_code}\n' -H $probeHeader -H 'X-Forwarded-For: 198.51.100.27' -H 'X-Real-IP: 198.51.100.27' -H 'Forwarded: for=198.51.100.27;proto=http' -H 'X-Forwarded-Proto: http' "${probeUrl}?cp4_case=forged-a"
kubectl -n studydesk logs deployment/web -c web --since=15m | Select-String '"cp4_case"'
kubectl -n studydesk logs api-0 -c api --since=15m | Select-String 'cp4_case='
```

Remove the mount before deleting the Secret, even if the diagnostic rollout failed. Wait for the ordinary web Pod to become ready so it uses the NGINX configuration from the image again.

```powershell
$removeProbe = @'
spec:
  template:
    spec:
      containers:
        - name: web
          volumeMounts:
            - mountPath: /etc/nginx/conf.d/default.conf
              $patch: delete
      volumes:
        - name: cp4-proxy-probe
          $patch: delete
'@
$probeFile = [IO.Path]::GetTempFileName()
try {
    [IO.File]::WriteAllText($probeFile, $removeProbe)
    kubectl -n studydesk patch deployment web --type=strategic --patch-file $probeFile
    if ($LASTEXITCODE -ne 0) { throw 'Could not remove the probe mount' }
    kubectl -n studydesk rollout status deployment/web --timeout=90s
    if ($LASTEXITCODE -ne 0) { throw 'Check the web rollout before deleting the probe Secret' }
    kubectl -n studydesk delete secret studydesk-cp4-proxy-probe
} finally {
    Remove-Item -LiteralPath $probeFile
}
```

### Backend regression tests

From `backend`, with `requirements.txt` installed, run:

```text
python -m unittest discover -s tests -v
```

The authentication and unit fixtures run in memory. For the full suite, run the tests in a Python 3.12 Linux container and set `STUDYDESK_INTEGRITY_MONGO_PORT` to the disposable MongoDB port reachable at `127.0.0.1` from the test process. Use a port such as `27179`. Several test fixtures reject `27017` and `27018` to guard against using an existing database.

### Data integrity and retries

Routes that coordinate item, tag, link and account writes acquire the per-user lock once through `get_account_writer`. The lock covers ownership checks, preflight and writes. Core helpers called by those routes must not acquire the same lock again. Waiting and active requests keep the lock alive, and its weak registry entry expires when the last request releases its reference.

The lock coordinates one API process. Standalone MongoDB cannot roll back work across documents or collections. A bulk 503 reports completed `{type, id}` targets separately from acknowledged modification or deletion counts. Retry the unresolved targets. A timed-out or canceled database command can still have an unknown outcome. Tag deletion retries recheck ownership and usage, then continue removing any remaining references before deleting the tag.

Run the backend regression suite with the command above. To include database operator tests, set `STUDYDESK_INTEGRITY_MONGO_PORT` to the published loopback port of a disposable MongoDB instance. The tests create and remove their own database on that instance. From `frontend`, run `node --test tests/bulkApi.test.js` to check client batching and partial progress.

### Database index deployment

Before deploying to an existing database, pause API writes and development Watch. With the target MongoDB running, use the current backend code to run the read-only preflight:

```powershell
docker compose -f docker-compose.dev.yml run --build --rm --no-deps api python -m core.indexes --check
```

For a non-Compose deployment, set `MONGO_URL` to the target MongoDB connection in the shell or deployment environment. From `backend`, run `python -m core.indexes --check` with the backend dependencies installed. Both commands inspect the same `studydesk` database that FastAPI uses.

The command reports pending index names and counts of invalid, noncanonical or conflicting user and link records without printing identity values. Missing indexes alone are expected on a fresh installation. A nonzero exit requires review before rollout. Incompatible names, options, or legacy constraints need an explicit deployment decision, and conflicting records need a separately approved repair. The preflight checks link keys and canonical order. It does not check whether either linked item exists.

Start or recreate the backend after a passing check. Its database role needs to read the target collections, list their indexes and create indexes. Startup checks existing definitions on every launch. Before building a missing unique index, it checks the affected collection's data. It then creates the missing baseline indexes and any corresponding empty collections. A build failure blocks API startup and names the affected index. Any earlier successful builds remain available on retry. Startup never replaces or drops an index.

The database enforces exact stored identity keys. External writers must apply the same lowercase email and canonical typed link rules as the API. Rerun the preflight after an import.

To rerun the index regressions, use `STUDYDESK_INTEGRITY_MONGO_PORT` as above. Run `node --test tests/*.test.js` from `frontend` to include the link and identity conflict tests.

### Library pagination

Use each `next_cursor` with the same effective filters, sort, and direction. A cursor rejected with HTTP 422 is recovered through **Reload results**. The Library keeps loaded rows and selection visible until you reload. Reload starts at the top with the same filters, then keeps only selected IDs present on the new first page and turns off select-all carryover.

Clients of `GET /notes/` still receive a JSON array. Check `X-Has-More` and pass `X-Next-Cursor`, when present, as the next request’s `cursor`. Tag metadata requests to `POST /tags/lookup` accept up to 100 IDs at a time.

The item listing API accepts `sort=tags` to order by the first alphabetical owned tag name. Items with no resolvable tag appear last. `GET /library?include_description=true` includes existing descriptions for catalog listings. [Library query parameters](docs/Database%20Queries.md#library-listings)

Cursor ordering is stable while the data is unchanged. Editing an item's sort value or renaming one of its tags between requests can move it across a page boundary. Run the backend suite against disposable MongoDB and `node --test tests/libraryPagination.test.js` from `frontend` to rerun the pagination regressions.

### Viewing and editing items

Notes, Files, Events, and Forms open in **View** from the Library, Dashboard, or a linked item. The header shows the title, tags, and clickable links. Notes display Markdown, Files show metadata and preview actions, Events summarize the saved schedule, and Forms show details and completed-attempt scores.

Turn off **View** to edit fields, tags, and links or use **Save changes** and **Delete**. Use the header **X** to close in either mode. Closing or switching back to View prompts before discarding unsaved edits. Creation and confirmation dialogs still offer **Cancel**. [Item modal checkpoint log](docs/item-view-modes-progress.md#cp4--final-frontend-verification)

#### Events in the Library

Each event or repeating series has one Library row. Use the **Event** filter under **Types** to show only Events. The Library's bulk actions can add or clear tags, remove links, and delete selected series.

1. Choose **Add item → Event**. Enter a title, a date in `YYYY-MM-DD`, and a 24-hour time in `HH:mm`. The calendar and clock buttons can fill those fields. The editor starts in your browser’s timezone. Changing only the timezone keeps the exact UTC start instant and updates the displayed local date and time. Pick a valid local time if the clock skips the one you entered. Leave **No duration** for a point in time, or set a duration to see the calculated end. An existing duration can be removed in the same control.
2. Turn on **Repeat** for a daily, weekly, monthly, or yearly series. Set the interval and, for weekly repetition, choose one or more weekdays. A series can continue indefinitely or end on an inclusive local date.
3. Use **Reminders** to add up to five distinct offsets, from **At event start** to 28 days before. **Custom offset** lets you combine days, hours, and minutes. Use the **Tags** picker to label the Event and the **Links** picker to connect it to Notes, Forms, Files, or other Events. Choose **Create** to save. When creating or editing a Tag, choose a color swatch or enter a six-digit hex color such as `#3b82f6`.
4. Open an Event to see its schedule in the saved timezone, including the end date for multi-day events, recurrence, and configured reminders. Turn off **View** to edit. **Save changes** applies edits to the whole series. Under **Excluded dates**, enter a date from the saved schedule and choose **Exclude** to skip it. Choose **Restore** next to a saved exclusion to remove it. Excluding or restoring a date leaves any other edits in your draft. Turning off repetition asks before clearing saved exclusions.
5. To remove an Event, turn off **View**, choose **Delete**, and confirm. This removes the whole series and its links. If StudyDesk cannot confirm a creation, check the Library for the Event before submitting another one.

Reminders appear inside an open, visible, signed-in StudyDesk tab when the API is reachable. Individual toasts show when the Event starts relative to now and offer **Open Event**. Reopening the app can surface undelivered reminders from the previous 24 hours. Delivery history belongs to that account in the current browser. See the [Events API, editor, and reminder behavior](docs/Database%20Queries.md#events).

### Forms API

Forms appear in `/library` by default and can be selected with `collections=forms`. They also participate in Tags, Links, and bulk actions. Forms routes use the session cookie and the same browser write protection as Notes. See the API reference for request bodies, response fields, and error statuses. [Generated API reference](http://localhost:8000/docs#/Forms)

| Endpoint | Behavior |
| --- | --- |
| `POST /forms/` | Create an empty form at question version `1`. Send a title and optional description, tags, and time limit. Omit `questions` or send `[]`. Returns `201` with `inserted_id`. |
| `GET /forms/` | List lightweight rows with the same filters, sorting, and cursor headers as Notes. The default page size is 50 and the maximum is 100. |
| `GET /forms/{form_id}` | Get the owned form, including its stored questions and question version. |
| `PATCH /forms/{form_id}` | Update metadata and preserve existing questions, the question version, and responses. Omitted fields keep their values. Use `null` to clear the description or time limit and `[]` to clear tags. |
| `DELETE /forms/{form_id}` | Remove the owned form and its links, attempts, and responses. Returns `{"deleted": 1}`. |

Individual routes return `404` for missing or foreign-owned forms. Individual, bulk, and account deletion return `409` before cleanup if a response for an owned form has an inconsistent owner. A cleanup interruption can return `503` after some dependent data has been removed. Retry the deletion to finish.

If a metadata update returns `503`, reload the form before retrying. MongoDB may have applied the update before the API lost its acknowledgment.

#### Starting a test

Send an authenticated `POST /forms/{form_id}/attempts` without a request body. An owned, nonempty form returns `201` with `attempt_id`, `form_id`, `title`, `description`, `questions_version`, `started_at`, `deadline`, `expires_at`, and the shuffled `questions`. Question and option IDs stay stable. The attempt includes only question IDs, titles, input types, and options with their IDs, answer text, and optional descriptions.

- Timed attempts return a `deadline` for the client countdown and an `expires_at` 10 seconds later for submission. The test page submits automatically when the countdown ends.
- Untimed attempts return `deadline: null` and expire 24 hours after starting. Metadata edits leave the stored times for existing attempts intact.
- Starting an empty form returns `409`. Missing or foreign-owned forms return `404`. An unconfirmed attempt write returns `503`. A retry starts a new attempt, and any earlier unconfirmed write ages out.
- Attempts are temporary. MongoDB removes expired attempts, and form or account deletion removes the associated owned attempts.

#### Submitting a test and reading results

| Endpoint | Behavior |
| --- | --- |
| `POST /forms/{form_id}/attempts/{attempt_id}/submit` | Send `{"answers": [{"question_id": 1, "option_ids": [2]}]}` or `{"answers": []}`. Returns `201` with the scored result, or `200` with the saved outcome on a matching retry. |
| `GET /forms/{form_id}/responses` | Returns the owner's completed attempts in `items`, plus `next_cursor`, `has_more`, and `results_revision`. Results are newest first. The default `limit` is 30 and the maximum is 100. |
| `GET /forms/{form_id}/responses/{response_id}` | Returns the owner's completed result by its ID, which is the original attempt ID. |

The server validates selections and computes `earned_points`, `max_points`, `score` as a percentage rounded to two decimal places, and `finish_time` in elapsed seconds. A correct single-choice or true/false answer earns one point. Multiple choice earns one point per correct selection and loses one point per incorrect selection, with a floor of zero per question. Unanswered questions earn zero points. The maximum is the number of correct options across all questions.

Submission must be checked before `expires_at`. A timed attempt submitted during the grace period records completion time capped at its stored deadline. An expired temporary record returns `410` while it exists. Once MongoDB removes it, a submission without a completed response returns `404`. Expired attempts with a completed response still support matching retries.

A matching retry can reorder answer entries or selected option IDs and can omit empty selections. Changed selections or a stale active attempt return `409`. If a write cannot be confirmed, retry the same attempt and answers after `503`. A confirmed result remains available if temporary cleanup fails.

Detailed results reconstruct question text, options, correct option IDs, and per-question points from the current form when its question version matches the saved result. Mismatched and older unversioned results return `questions: null` with their saved selections and totals.

#### Editing questions, resetting results, and discarding attempts

| Endpoint | Behavior |
| --- | --- |
| `PUT /forms/{form_id}/questions` | Send `expected_questions_version` from the form and the full `questions` array. Use `[]` to clear it. A changed edit with saved results returns `409` with `confirmation_required` and `result_count` before cleanup. Resend the edit with `confirm: true` to delete those results and invalidate earlier attempts. |
| `DELETE /forms/{form_id}/responses?expected_results_revision=N` | Use `results_revision` from history. Delete all earlier results and discard earlier attempts while preserving the form's questions, version, metadata, and timestamps. Returns `204`. |
| `DELETE /forms/{form_id}/attempts/{attempt_id}` | Discard the temporary attempt. Returns `204` for an owned form even if the attempt was already removed. Completed results stay available. |

Question and option order are saved as supplied. A reorder is an edit. A request that only reorders correct-option IDs is a no-op, since those IDs represent a set. No-op edits preserve versions, timestamps, attempts, and results. An outdated question version returns `409` with the current version.

Edits and resets advance the results revision before cleanup. Old results disappear from history and old attempts become ineligible for submission at that point. Interrupted cleanup returns `503`. The next form or test write resumes cleanup. A reset retry can return `204` for the immediately preceding revision only if the stored operation type is a reset. A question edit that advanced the revision returns `409` to that reset request. Reload history after a revision change to get a new cursor.

#### Forms in the Library

Create a form from the Library's add-item menu. The form modal opens in View with the description, question count, optional time limit, latest completed score, and average across all completed attempts. The scores appear after all history pages load. An empty history shows **Not taken yet**. Turn off **View** to edit metadata, tags, links, or the time limit.

Use **Edit questions**, **Take test**, or **View results** from the footer in either mode. The builder displays questions in authored order and enables **Take test** once a nonempty question list is saved and there are no pending edits or unresolved writes. Form pages use an in-app **Back** button that restores the originating route and its Library filters, when present.

The test page displays one shuffled question at a time and keeps unfinished selections in memory. The header **Submit** accepts unanswered questions after confirmation. The last question also offers **Submit** once an answer is selected. Leaving an active test prompts the user before discarding the attempt.

Results show points, percentage, completion time, and question detail when available. The detail uses green for selected correct answers, red for selected incorrect answers, and yellow with a **!** for missed correct answers. Unselected incorrect answers use default styling. History loads all pages before calculating attempt count, average, best score, and score progression. To reset results, use **Reset results** in the form modal's Edit mode. Confirming the reset also invalidates unfinished attempts.

### Frontend reliability checks

The note and Library tag pickers search all pages. Filters apply as selections change. An inline tag is saved independently of the note, so closing the note leaves the tag available.

A protected API response with HTTP 401 triggers a shared session check. Confirmed expiration clears private state and redirects to Login. A temporary check failure offers Retry when the account is unknown and preserves the current view for a verified account. The server authorizes requests independently. Session teardown is local to the tab that observes it. A write already sent may finish on the server after its modal closes or the browser cancels it.

Run `node --test --test-concurrency=1 "tests/*.test.js"` from `frontend`. Set `STUDYDESK_TEST_CHROME` to an installed Chromium executable to include browser regressions. They use temporary profiles and a local mock API. Run `npm run lint` and `npm run build` for the frontend release checks.

For Dashboard release verification, open the production build in Chromium against FastAPI with disposable MongoDB and an isolated uploads root. Verify the four views, independent layouts, interrupted saves, and persistence with disposable accounts. [Dashboard V1 verification](docs/dashboard-v1-progress.md#cp11--final-verification-and-documentation)

For live Forms verification, run the current API against a fresh MongoDB instance and temporary upload storage. Build the frontend with `VITE_API_URL` pointing to that API and add the exact frontend origin to `FRONTEND_ORIGINS`. Use disposable accounts to exercise the lifecycle through the browser and API. For a history pagination check, complete at least 101 attempts on one form to cross the frontend's 100-item fetch size. The frontend test suite and live checks cover different failure modes, so run both for a release check.

### Logs (in a second terminal)
```
docker compose -f docker-compose.dev.yml logs -f api

```

### Seeding 

Set `STUDYDESK_DEMO_PASSWORD` in your shell before running these commands. Use a new password when creating the demo account, or supply its current password for reset or clear. The demo username is `studydesk-demo`.

The seed script accepts only a local HTTP port. Its CLI default is `80`, and Compose uses port `8000` inside the API container.

**Seed**
```
docker compose -f docker-compose.dev.yml exec -e STUDYDESK_DEMO_PASSWORD api python seed.py --dev --api-port 8000
```
**Reset**
```
docker compose -f docker-compose.dev.yml exec -e STUDYDESK_DEMO_PASSWORD api python seed.py --dev --api-port 8000 --reset
```
**Clear the demo workspace**
```
docker compose -f docker-compose.dev.yml exec -e STUDYDESK_DEMO_PASSWORD api python seed.py --dev --api-port 8000 --clear
```

### Shadcn preset code
b2C8Rr6hs

## Project status

The app supports password authentication, the Library, Notes, Files, Forms, Events, Tags, bidirectional links, and bulk actions. Tags may share a display name. Search uses case-insensitive substring matching. Files support upload, preview, and download. Forms support question editing, timed and untimed tests, detailed results, attempt history, statistics, and result resets. Events support recurrence, exclusions, and in-app reminders. Dashboard V1 supports saved, editable Table, Catalog, Calendar, and Single containers. Google sign-in is deferred. [Dashboard checkpoint log](docs/dashboard-v1-progress.md) · [API documentation](docs/Database%20Queries.md) · [Audit reconciliation](docs/technical-audit-reconciliation.md)



## Problem
Students use too many disconnected tools (Notion, Google Disk , Google Calendar/ Notion Calendar, RemNote, AnkiCards). They need **one place** to plan, study, and track progress — with items that can **talk to each other**.

##  Solution
A **modular dashboard web app** where students add resizable containers for notes, files, events, and forms.

---

## Core Concept
-  Dashboard with draggable, resizable, filterable containers
-  Each container is a reusable component  
- Items are connected via links which work as a shortcut to related items
- Tags connect broader themes but can separate items into niche domains

---

## Visual Example (not final design)
> [!NOTE]
> Everything was done by hand with the use of [shadcn/create Figma community kit](https://www.figma.com/community/file/1342715840824755935/shadcn-ui-components-with-variables-tailwind-classes-updated-september-2026).

<img width="597" height="1280" alt="TabletFinishedTest" src="https://github.com/user-attachments/assets/65bdbba9-f4f6-4eda-9e43-f5a9d2ead8e9" />
<img width="798" height="1284" alt="TableTest" src="https://github.com/user-attachments/assets/544a262d-23ec-484f-8150-d1131d15578e" />
<img width="1799" height="1279" alt="PCDashboard" src="https://github.com/user-attachments/assets/3e4881d8-327f-4fcf-afe2-f5a76f9f30f4" />
<img width="596" height="1284" alt="MobileWidgetTypes" src="https://github.com/user-attachments/assets/eba6fc33-89ad-433d-ab66-507833f86340" />
<img width="366" height="1281" alt="MobileDashboard" src="https://github.com/user-attachments/assets/45e8a303-4d0c-47d8-8336-3fbe3252c54b" />
<img width="588" height="1284" alt="CreatingContainer" src="https://github.com/user-attachments/assets/a67ea237-2cb8-4a6a-9998-b4185db83a2e" />

# Items 


##  Note
Notes are markdown documents editable directly in the app
## Archive
Files are available in the Library and in Dashboard Table, Catalog, and Single containers. Upload JPEG, PNG, and PDF files and link them to supported items.
## Calendar
Basic calendar where you can create events as in Google Calendar with the ability to repeat events and adding reminders ahead of time.
## Form
Forms with multiple types of questions to quiz yourself on your knowledge.

## Dashboard containers

- **Add container** opens the type cards. Selecting a type opens its compatible views. Selecting Table, Catalog, or Calendar opens the title and optional tags step. Selecting Single immediately creates an empty shortcut with a default title. Type and view are fixed at creation.
- Notes, Files, and Forms support Table, Catalog, and Single. Events support Calendar and Single. Table and Catalog have independent, cursor-paginated listings. Calendar shows filtered monthly occurrences. The Single outline gear lets you select, replace, or clear a same-type item. Table, Catalog, and Calendar provide filter previews with their own Save and Cancel.
- **Edit dashboard** enables moving, resizing, and swapping, plus inline renaming for Table, Catalog, and Calendar. The dock Save persists titles and layout changes, and Cancel discards outstanding drafts. Add and confirmed Remove take effect immediately. Removing a container keeps the displayed items.
- The grid stores independent desktop, tablet, and mobile rectangles and displays 12, 6, or 2 columns based on its measured width. Review and Save to persist proposed repairs for legacy layouts. The API separately enforces structural geometry, version, and collision checks. [Geometry and limits](docs/database-schema.md#layout) · [Container API](docs/Database%20Queries.md#containers) · [Checkpoint log](docs/dashboard-v1-progress.md)

---

# Technical Decisions
> [!IMPORTANT]
> These are current decisions, not final ones — several are still open questions (see progress.md).
- **One active account per session** (multi‑account switching can be added later)
- **File uploads stored by the app** (with size limits in v1)
- **Note content is markdown editable in app**
- **Archive files can be linked to anything**
- **Calendar supports calendar and single views** 
- **Note, Archive, and Form support table, catalogue and single view**
- **Container type and view are set at creation and immutable**

---

#  Tech Stack

React + Tailwind  
        ↓  
FastAPI  
        ↓  
Pydantic  
        ↓  
MongoDB

---

# Input validation design
Implemented endpoints validate requests through FastAPI and Pydantic. MongoDB enforces the documented baseline indexes. The guidelines below also cover planned features and draft database validators.

## General Validation Strategies
- **Schema validation**: strict schemas for each request body; reject unknown fields.
- **Regex validation**: enforce formats (email, HEX colors, filenames, allowed tag characters).
- **Length limits**: cap title/tag/description/prompt sizes before insert.
- **Enum/lookup validation**: verify type/status exists and is active.
- **Cross‑field rules**: end date after start date, positive time limits, score in range.
- **File checks**: MIME allowlist, size limits, filename sanitization, store with safe server‑side name.
- **HTML/JS sanitization**: strip scripts from any user‑generated text rendered in UI, leave only Markdown formatting .
- **Rate limiting**: block abuse on uploads or repeated requests.

These checks keep invalid or malicious data out of the system even before the database layer.

---
#  Database and API
FastAPI stores items and tags in separate MongoDB collections. Bidirectional typed item relationships are stored in the links collection. The diagram below is a historical design reference.

<img width="3408" height="4848" alt="Database" src="https://github.com/user-attachments/assets/db802f8e-6700-4cad-b530-e2a698e90615" />
[Database schema and baseline index definitions](docs/database-schema.md#baseline-indexes)




# Student Dashboard – Data Model




Samuel Svoboda IT3 SŠPU
