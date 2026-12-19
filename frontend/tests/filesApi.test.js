import assert from "node:assert/strict"
import { after, before, test } from "node:test"
import { MutationObserver, QueryClient, onlineManager } from "@tanstack/react-query"
import { createServer } from "vite"
import { getFileSelection, MAX_UPLOAD_BYTES, replaceFilePreview, suggestFileTitle } from "../src/lib/fileSelection.js"

let server, filesApi, clientApi, uploadFlow, runModalWrite
before(async () => {
    server = await createServer({ server: { middlewareMode: true, watch: null, ws: false }, appType: "custom" })
    const [files, client, upload, modal] = await Promise.all([
        server.ssrLoadModule("/src/api/filesApi.js"),
        server.ssrLoadModule("/src/api/client.js"),
        server.ssrLoadModule("/src/hooks/useFileUpload.js"),
        server.ssrLoadModule("/src/hooks/useModalWork.js"),
    ])
    filesApi = files
    clientApi = client
    uploadFlow = upload
    runModalWrite = modal.runModalWrite
})
after(async () => server?.close())

const file = new File(["sample bytes"], "class.JPG", { type: "image/jpeg" })
const tags = ["000000000000000000000001"]
const links = ["note", "file"].map((item_type, index) => ({
    item_type, item_id: String(2 + index).padStart(24, "0"), title: item_type,
}))
const fileId = "000000000000000000000004"
const details = { title: "Class notes", tags }
const pathname = url => new URL(url, "http://fixture").pathname

test("sends authenticated multipart with only a file and text metadata", async t => {
    const signal = new AbortController().signal
    t.mock.method(globalThis, "fetch", async (url, options) => {
        assert.ok(pathname(url).endsWith("/files/"))
        assert.equal(options.method, "POST")
        assert.equal(options.credentials, "include")
        assert.equal(options.signal, signal)
        assert.equal(new Headers(options.headers).has("Content-Type"), false)
        assert.ok(options.body instanceof FormData)
        assert.deepEqual([...options.body.keys()], ["file", "metadata"])
        const binary = options.body.get("file")
        assert.deepEqual([binary.name, binary.type, await binary.text()], [file.name, file.type, "sample bytes"])
        assert.equal(options.body.get("metadata"), JSON.stringify(details))
        return Response.json({ id: fileId }, { status: 201 })
    })
    assert.deepEqual(await filesApi.uploadFile(file, details, { signal }), { id: fileId })
})

test("converts headers into a cursor page and keeps JSON metadata reads and patches", async t => {
    const { signal } = new AbortController()
    const requests = []
    t.mock.method(globalThis, "fetch", async (url, options) => {
        assert.equal(options.signal, signal)
        requests.push([new URL(url, "http://fixture"), options])
        if (pathname(url).endsWith("/files/")) {
            return Response.json([{ id: fileId }], { headers: { "X-Has-More": "true", "X-Next-Cursor": "next/+" } })
        }
        return Response.json({ id: fileId })
    })
    const filters = { q: "Class notes", ids: [fileId, links[1].item_id], tags, match: "all", cursor: "previous/+", signal }
    assert.deepEqual(await filesApi.fetchFiles(filters), { items: [{ id: fileId }], has_more: true, next_cursor: "next/+" })
    const params = requests[0][0].searchParams
    for (const [name, value] of Object.entries({ q: filters.q, match: "all", cursor: filters.cursor, sort: "updated_at", order: "desc", limit: "50" })) {
        assert.equal(params.get(name), value)
    }
    assert.deepEqual(params.getAll("ids"), filters.ids)
    assert.deepEqual(params.getAll("tags"), tags)
    await filesApi.getFile(fileId, { signal })
    await filesApi.updateFile(fileId, details, { signal })
    assert.ok(requests[1][0].pathname.endsWith(`/files/${fileId}`))
    assert.equal(requests[1][1].method, "GET")
    assert.equal(requests[2][1].method, "PATCH")
    assert.equal(new Headers(requests[2][1].headers).get("Content-Type"), "application/json")
    assert.deepEqual(JSON.parse(requests[2][1].body), details)
})

test("returns binary blobs and still verifies a protected 401 before throwing the original response", async t => {
    const { signal } = new AbortController()
    const unauthorized = Response.json({ detail: "Unauthorized" }, { status: 401 })
    const session = {}
    const verified = []
    const remove = clientApi.registerSessionVerification({
        capture: () => session,
        verify: async scope => verified.push(scope),
    })
    t.after(remove)
    t.mock.method(globalThis, "fetch", async (url, options) => {
        assert.equal(options.signal, signal)
        assert.equal(options.credentials, "include")
        if (pathname(url).endsWith("/download")) return unauthorized
        assert.ok(pathname(url).endsWith("/preview"))
        return new Response(new Uint8Array([0, 255, 13]), { headers: { "Content-Type": "image/png" } })
    })
    const blob = await filesApi.fetchFilePreview(fileId, { signal })
    assert.equal(blob.type, "image/png")
    assert.deepEqual([...new Uint8Array(await blob.arrayBuffer())], [0, 255, 13])
    await assert.rejects(filesApi.downloadFile(fileId, { signal }), error => error === unauthorized)
    assert.deepEqual(verified, [session])
})

function uploadHarness(t) {
    const pendingFile = { current: null }
    const controller = new AbortController()
    const session = { userId: "owner", signal: controller.signal }
    const signal = AbortSignal.any([controller.signal, new AbortController().signal])
    const queryClient = new QueryClient()
    const invalidated = []
    t.mock.method(queryClient, "invalidateQueries", async ({ queryKey }) => invalidated.push(queryKey))
    const write = request => runModalWrite(request, { session, signal, queryClient })
    const observer = new MutationObserver(queryClient, {
        ...uploadFlow.fileUploadDefaults,
        mutationFn: values => uploadFlow.uploadWithLinks(pendingFile.current, values, { signal, write }),
    })
    t.after(() => { observer.reset(); queryClient.clear() })

    return {
        pendingFile, controller, session, invalidated, observer,
        submit: (values = { ...details, links }) => uploadFlow.submitFileUpload(pendingFile, observer.mutate, file, values),
    }
}

test("blocks duplicate submissions, keeps binary out of mutation state, and reports a partial link failure", async t => {
    const { pendingFile, session, submit, invalidated, observer } = uploadHarness(t)
    const writes = []
    let finishUpload
    t.mock.method(globalThis, "fetch", async (url, options) => {
        const path = pathname(url)
        if (path.endsWith("/files/")) {
            assert.equal(options.signal, session.signal)
            return new Promise(resolve => { finishUpload = resolve })
        }
        if (path.endsWith(`/links/file/${fileId}`)) return Response.json([])
        assert.ok(path.endsWith("/links/"))
        assert.equal(options.signal, session.signal)
        writes.push(JSON.parse(options.body))
        return writes.length === 1
            ? Response.json({}, { status: 201 })
            : Response.json({ detail: "Unavailable" }, { status: 503 })
    })
    const values = { ...details, links }
    const first = submit(values)
    assert.equal(pendingFile.current, file)
    assert.equal(await submit(values), null)
    assert.deepEqual(observer.getCurrentResult().variables, values)
    finishUpload(Response.json({ id: fileId }, { status: 201 }))
    assert.deepEqual(await first, { file: { id: fileId }, linksFailed: true })
    assert.equal(pendingFile.current, null)
    assert.deepEqual(writes.map(write => [write.item_a_type, write.item_a_id, write.item_b_type, write.item_b_id]),
        links.map(link => ["file", fileId, link.item_type, link.item_id]))
    assert.deepEqual(invalidated, [["library", "owner"], ["tags", "owner"]])
})

test("failed upload surfaces the error, refreshes the account and clears its lock without a retry", async t => {
    const startedOnline = onlineManager.isOnline()
    onlineManager.setOnline(false)
    t.after(() => onlineManager.setOnline(startedOnline))
    const { pendingFile, submit, invalidated, observer } = uploadHarness(t)
    const failure = new TypeError("Connection lost")
    const fetch = t.mock.method(globalThis, "fetch", async () => { throw failure })
    const values = { ...details, links }
    await assert.rejects(submit(values), error => error === failure)
    assert.equal(fetch.mock.callCount(), 1)
    assert.deepEqual(observer.getCurrentResult().variables, values)
    assert.equal(pendingFile.current, null)
    assert.deepEqual(invalidated, [["library", "owner"], ["tags", "owner"]])
})

test("an upload response after session teardown cannot dispatch links or refresh another session", async t => {
    const { controller, submit, invalidated, pendingFile } = uploadHarness(t)
    const fetch = t.mock.method(globalThis, "fetch", async () => {
        // Simulate a response that completed despite the request's abort.
        controller.abort()
        return Response.json({ id: fileId }, { status: 201 })
    })
    await assert.rejects(submit(), { name: "AbortError" })
    assert.equal(fetch.mock.callCount(), 1)
    assert.deepEqual(invalidated, [])
    assert.equal(pendingFile.current, null)
})

test("validates file selection and derives the title without the final extension", () => {
    assert.deepEqual(getFileSelection([file]), { file, format: "JPEG" })
    assert.equal(getFileSelection([{ name: "test.pdf", size: MAX_UPLOAD_BYTES }]).format, "PDF")
    assert.throws(() => getFileSelection([file, file]), /one file/)
    assert.throws(() => getFileSelection([{ name: "test.svg", size: 1 }]), /PDF, PNG/)
    assert.throws(() => getFileSelection([{ name: "test.pdf", size: 0 }]), /empty/)
    assert.throws(() => getFileSelection([{ name: "test.pdf", size: MAX_UPLOAD_BYTES + 1 }]), /10 MiB/)
    assert.equal(suggestFileTitle("  multiple.parts.JPEG"), "multiple.parts")
    assert.equal(suggestFileTitle("😊".repeat(160) + ".pdf"), "😊".repeat(150))
})

test("releases image object URLs on replacement and disposal", t => {
    const create = t.mock.method(URL, "createObjectURL", () => "blob:local")
    const revoke = t.mock.method(URL, "revokeObjectURL", () => {})
    assert.equal(replaceFilePreview("blob:old", file), "blob:local")
    assert.equal(replaceFilePreview("blob:local"), null)
    assert.equal(replaceFilePreview(null), null)
    assert.deepEqual(create.mock.calls.map(call => call.arguments), [[file]])
    assert.deepEqual(revoke.mock.calls.map(call => call.arguments), [["blob:old"], ["blob:local"]])
})
