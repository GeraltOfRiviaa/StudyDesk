# Production deployment

These instructions describe the StudyDesk production image and the checked-in school deployment. The hostname below is the configured target in the Ingress. See [architecture](architecture.md) and [security](security.md) for application behavior and security controls.

## Production builds

Build the two production targets from their respective contexts:

```text
docker build --target prod -t studydesk-api:prod backend
docker build --target prod -t studydesk-web:prod frontend
```

The [frontend Dockerfile](../frontend/Dockerfile) compiles React with `VITE_API_URL=/api` and copies the build into NGINX. The value is public and embedded at build time. The Kubernetes deployment uses the same bundle for every public domain. The [backend Dockerfile](../backend/Dockerfile) runs one non-root Uvicorn worker. Supply `MONGO_URL` and `JWT_SECRET` at runtime. Environment files are excluded from both build contexts.

The browser sends API calls to the web origin, including cookies. [NGINX](../frontend/nginx.conf) serves assets and HTML navigation for the routes in `frontend/src/App.jsx`. It forwards `/api/...` to `api:8000` and removes the prefix on the upstream request. Uvicorn knows the public `/api` mount, so API redirects and OpenAPI URLs retain it. FastAPI still checks the browser origin on writes and controls file ranges. NGINX streams uploads and responses with an `11 MiB` request-body cap. The school Ingress terminates HTTPS and forwards all paths, including `/api/...`, to `web:8080` over HTTP. NGINX returns relative API redirects so the browser keeps the public HTTPS origin.

Run the [local production smoke test](testing.md#production-smoke-test) before rollout.

## Rancher rollout

Render the [Kubernetes bundle](../deploy/kubernetes/kustomization.yaml) offline with `kubectl kustomize deploy/kubernetes`. It includes the workloads and Ingress for the existing `studydesk` namespace. For a first rollout, import `workloads.yaml` in Rancher and complete the Ceph check below before importing the rendered bundle to enable public traffic.

Both workloads use the versioned GHCR images declared in the manifest with `imagePullPolicy: Always`. The API reads `MONGO_URL` and `JWT_SECRET` from the existing `studydesk` Secret and mounts the 5 GiB `studydesk-uploads` PVC at `/data/uploads`. `FRONTEND_ORIGINS` is `https://studydesk.kube.sspu-opava.cz` and `AUTH_COOKIE_SECURE` is enabled. Keep `FORWARDED_ALLOW_IPS` empty and the API at one worker and one replica so auth limits apply across the deployment.

Kubelet calls `/health/live` and `/health/ready` on the API Pod. Startup allows roughly ten minutes for storage verification, index setup and reconciliation. Liveness checks that the process is responding. Readiness uses a bounded MongoDB ping and confirms that the uploads directory still has its startup identity. The web Pod checks `/index.html` independently. NGINX keeps API health probes internal.

**Ceph release gate.** Inspect the bound PVC, its StorageClass and CSI driver during rollout. The manifest requests UID/GID `10001` and `fsGroup: 10001`. Confirm the actual API Pod identity with `kubectl -n studydesk exec api-0 -- id` and directory permissions with `kubectl -n studydesk exec api-0 -- ls -ldn /data/uploads`. Wait for the first Pod to become ready before enabling traffic. Its startup calls `verify_storage()` as the runtime user, which creates, writes, reads and removes a temporary file on the mounted Ceph volume. If the mount is unwritable, startup fails. Resolve the ownership or group-write permissions with the storage administrator, then repeat the rollout check. A local Docker volume exercise cannot verify Ceph permissions.

**Single writer.** Keep the backend at one StatefulSet replica and one Uvicorn worker. Scaling above either limit or force-deleting its Pod is unsafe. A replacement could overlap with the original writer, and upload reservations, file recovery and account locks depend on exclusive access. Use graceful termination and confirm the old process has stopped before any manual recovery that could start a replacement. Take coordinated backups of MongoDB and the uploads volume. Stop the API before restoring the pair.

## HTTPS Ingress and upload verification

The school's wildcard DNS covers `studydesk.kube.sspu-opava.cz`. The [Ingress](../deploy/kubernetes/ingress.yaml) uses class `nginx` and asks cert-manager to issue a certificate via `letsencrypt-prod` and store it in `studydesk.kube.sspu-opava.cz-tls`. [Cert-manager Ingress configuration](https://cert-manager.io/docs/usage/ingress/)

The operator verified uploads through the F5 Ingress using `nginx.org/client-max-body-size: "11m"`. The cap allows the full multipart request, including the file and form overhead. The same Ingress uses `nginx.org/ssl-redirect: "true"` for HTTP-to-HTTPS redirects. [F5 NGINX annotations](https://docs.f5.com/nginx-ingress-controller/configuration/ingress-resources/advanced-configuration-with-annotations/)

1. After deployment, open `https://studydesk.kube.sspu-opava.cz` and verify the browser trusts the certificate for that hostname. Use the first command below to check that HTTP redirects to the HTTPS address. The second command should return `307` with `Location: /api/files/?limit=1`, which preserves the HTTPS origin, `/api` prefix, and query string when the browser follows it.

   ```powershell
   curl.exe -sS -D - -o NUL http://studydesk.kube.sspu-opava.cz/library
   curl.exe -sS -D - -o NUL 'https://studydesk.kube.sspu-opava.cz/api/files?limit=1'
   ```

2. Sign in through the public HTTPS site. Open browser DevTools on the **Network** tab and upload a valid PDF through the Library. Choose a PDF close to the **10 MiB** file limit (`10,485,760` bytes). Confirm `POST /api/files/` returns `201`. Record the file size in bytes and the status, then download the file and compare it with the original. The **11 MiB** request cap covers the file plus multipart fields and boundaries.
3. If the upload returns `413`, record the size and timestamp. Look for the request in the frontend NGINX access log in Rancher and compare it with any available school Ingress logs. If it never reached the web Pod, ask the school administrator to check the effective request limit for this host. If needed, test smaller valid files to record the largest size that succeeds and repeat the near-limit upload after a setting changes.

## Publish production images

Once the [workflow](../.github/workflows/publish-images.yml) is on the default branch, open **Actions → Publish StudyDesk images → Run workflow** on GitHub. Select the branch you intend to publish and enter the `version` input. It defaults to `v1` and accepts version tags such as `v1.1`, `v1.2.3`, and `v2.0.0-rc.1` (up to 128 characters). Use a new tag for each new release.

The workflow builds and smoke-tests both `linux/amd64` production images before logging in to GHCR. It pushes the same tag to `ghcr.io/geraltofriviaa/studydesk-backend` and `ghcr.io/geraltofriviaa/studydesk-frontend`. The run’s **Summary** lists the source commit, tagged images, and digest-pinned references. Both digests are required for a complete release.

The workflow uses GitHub’s built-in `GITHUB_TOKEN` and labels both images with the StudyDesk repository URL. If GHCR denies access to an existing package, open that package’s **Package settings**, confirm its linked repository, and give `GeraltOfRiviaa/StudyDesk` **Write** access under **Manage Actions access**. [GitHub package permissions](https://docs.github.com/en/packages/learn-github-packages/configuring-a-packages-access-control-and-visibility)

If the build or smoke test fails, fix the failing step before starting a new run. If publishing fails or a digest is missing, check the run logs and both package tags in GHCR. A push can finish even if the digest lookup fails. After fixing the cause, use **Re-run all jobs** on the original run to rebuild, verify, and publish both images with the original commit and tag. The rerun can replace a tag from the partial publish. Use the two digests from the completed run.

## Network isolation and proxy trust

Apply the [NetworkPolicies](../deploy/kubernetes/network-policies.yaml) separately from the workload bundle. They allow the frontend Pods to reach FastAPI on TCP 8000 and the API Pods to reach MongoDB on TCP 27017. The source labels identify Pods in the same namespace. The policies leave the frontend's incoming traffic and workload egress as configured. Pod labels continue to match when addresses change. Keep control of workload labels and Pod creation in the namespace, and verify enforcement by the cluster network plugin. Kubernetes permits traffic from a Pod's own node, including kubelet probes. [Kubernetes NetworkPolicies](https://kubernetes.io/docs/concepts/services-networking/network-policies/)

The operator confirmed both NetworkPolicies passed live verification in `studydesk`. The frontend could reach FastAPI and FastAPI could reach MongoDB. The temporary test Pod could not reach either protected destination after the policies were applied. Repeat the checks below after changing a selector or adding an allowed client.

### Apply and verify each policy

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

### Investigate forwarded headers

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

## Database index deployment

Before deploying to an existing database, pause API writes and development Watch. With the target MongoDB running, use the current backend code to run the read-only preflight:

```powershell
docker compose -f docker-compose.dev.yml run --build --rm --no-deps api python -m core.indexes --check
```

For a non-Compose deployment, set `MONGO_URL` to the target MongoDB connection in the shell or deployment environment. From `backend`, run `python -m core.indexes --check` with the backend dependencies installed. Both commands inspect the same `studydesk` database that FastAPI uses.

The command reports pending index names and counts of invalid, noncanonical or conflicting user and link records without printing identity values. Missing indexes alone are expected on a fresh installation. A nonzero exit requires review before rollout. Incompatible names, options, or legacy constraints need an explicit deployment decision, and conflicting records need a separately approved repair. The preflight checks link keys and canonical order. It does not check whether either linked item exists.

Start or recreate the backend after a passing check. Its database role needs to read the target collections, list their indexes and create indexes. Startup checks existing definitions on every launch. Before building a missing unique index, it checks the affected collection's data. It then creates the missing baseline indexes and any corresponding empty collections. A build failure blocks API startup and names the affected index. Any earlier successful builds remain available on retry. Startup never replaces or drops an index.

The database enforces exact stored identity keys. External writers must apply the same lowercase email and canonical typed link rules as the API. Rerun the preflight after an import.

For automated index checks against a disposable database, see [backend tests](testing.md#backend-tests). [Baseline indexes](database-schema.md#baseline-indexes)
