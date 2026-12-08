import assert from "node:assert/strict"
import { after, before, test } from "node:test"
import { createServer } from "vite"

let server, files, content, management, runModalWrite
before(async () => {
    server = await createServer({ server: { middlewareMode: true, watch: null, ws: false }, appType: "custom" })
    const [filesApi, fileContent, fileManagement, modalWork] = await Promise.all([
        server.ssrLoadModule("/src/api/filesApi.js"),
        server.ssrLoadModule("/src/lib/fileContent.js"),
        server.ssrLoadModule("/src/hooks/useFileManagement.js"),
        server.ssrLoadModule("/src/hooks/useModalWork.js"),
    ])
    files = filesApi
    content = fileContent
    management = fileManagement
    runModalWrite = modalWork.runModalWrite
})
after(async () => server?.close())

const file = { id: "000000000000000000000001", filename: "příprava.pdf", mime_type: "application/pdf", title: "Original", tags: [] }
const tag = "000000000000000000000002"
const link = { item_type: "note", item_id: "000000000000000000000003", title: "Note" }
const changed = { ...file, title: "Updated", tags: [tag] }
const pathOf = url => new URL(url, "http://fixture").pathname

function scope() {
    const controller = new AbortController()
    const session = { userId: "owner", signal: controller.signal }
    const signal = AbortSignal.any([controller.signal, new AbortController().signal])
    const invalidated = []
    const queryClient = { cancelQueries: () => {}, invalidateQueries: ({ queryKey }) => invalidated.push(queryKey) }
    return {
        signal, controller, session, invalidated,
        write: request => runModalWrite(request, { signal, session, queryClient }),
    }
}

test("checks PDF availability with an authenticated one-byte range and uses the same API URL for native navigation", async t => {
    const { signal } = scope()
    t.mock.method(globalThis, "fetch", async (url, options) => {
        assert.equal(url, files.filePreviewUrl(file.id))
        assert.ok(pathOf(url).endsWith(`/files/${file.id}/preview`))
        assert.equal(options.credentials, "include")
        assert.equal(options.signal, signal)
        assert.equal(new Headers(options.headers).get("Range"), "bytes=0-0")
        return new Response("%", { status: 206, headers: { "Content-Type": "application/pdf" } })
    })
    assert.equal(await content.readFilePreview(file.id, file.mime_type, signal), null)
})

test("distinguishes confirmed content loss from temporary, session, access and record failures", async () => {
    for (const [error, expected] of [
        [Response.json({ detail: { code: "file_content_unavailable" } }, { status: 409 }), "unavailable"],
        [Response.json({ detail: "Unrelated conflict" }, { status: 409 }), "temporary"],
        [Response.json({ detail: { code: "file_storage_unavailable" } }, { status: 503 }), "temporary"],
        [new TypeError("fetch failed"), "temporary"],
        [new Response(null, { status: 401 }), "session"],
        [new Response(null, { status: 403 }), "access"],
        [new Response(null, { status: 404 }), "missing"],
    ]) {
        assert.equal(await content.fileContentFailure(error), expected)
    }
})

test("downloads the cached image with its original filename and releases the temporary URL", async t => {
    const blob = new Blob(["bytes"], { type: "image/png" })
    const image = { ...file, filename: "příprava.png", mime_type: blob.type }
    const createUrl = t.mock.method(URL, "createObjectURL", () => "blob:download")
    const revokeUrl = t.mock.method(URL, "revokeObjectURL", () => {})
    const fetch = t.mock.method(globalThis, "fetch", async () => assert.fail("Image already loaded"))
    const timer = t.mock.method(globalThis, "setTimeout", () => {})
    const actions = []
    const anchor = { click: () => actions.push("click"), remove: () => actions.push("remove") }
    globalThis.document = {
        createElement: tagName => { assert.equal(tagName, "a"); return anchor },
        body: { append: element => { assert.equal(element, anchor); actions.push("append") } },
    }
    t.after(() => { delete globalThis.document })

    await content.downloadFileToBrowser(image, blob, scope().signal)
    assert.deepEqual(actions, ["append", "click", "remove"])
    assert.equal(anchor.download, image.filename)
    assert.equal(anchor.href, "blob:download")
    assert.deepEqual(createUrl.mock.calls[0].arguments, [blob])
    assert.equal(fetch.mock.callCount(), 0)
    assert.equal(revokeUrl.mock.callCount(), 0)
    timer.mock.calls[0].arguments[0]()
    assert.deepEqual(revokeUrl.mock.calls[0].arguments, ["blob:download"])
})

test("does not create an object URL when a binary response arrives after session teardown", async t => {
    const lifetime = scope()
    const createUrl = t.mock.method(URL, "createObjectURL", () => assert.fail("Download belongs to a retired session"))
    t.mock.method(globalThis, "fetch", async (_url, options) => {
        assert.equal(options.signal, lifetime.signal)
        lifetime.controller.abort()
        return new Response("bytes", { headers: { "Content-Type": "application/pdf" } })
    })

    await assert.rejects(content.downloadFileToBrowser(file, null, lifetime.signal), { name: "AbortError" })
    assert.equal(createUrl.mock.callCount(), 0)
})

test("patches only the submitted metadata and skips link writes for a metadata-only save", async t => {
    const lifetime = scope()
    const fetch = t.mock.method(globalThis, "fetch", async (url, options) => {
        assert.ok(pathOf(url).endsWith(`/files/${file.id}`))
        assert.equal(options.method, "PATCH")
        assert.equal(options.signal, lifetime.session.signal)
        assert.deepEqual(JSON.parse(options.body), { title: changed.title })
        return Response.json(changed)
    })
    const result = await management.saveFileChanges(file.id, { metadata: { title: changed.title } }, lifetime)
    assert.deepEqual(result, { saved: true, file: changed })
    assert.equal(fetch.mock.callCount(), 1)
    assert.deepEqual(lifetime.invalidated, [["library", "owner"], ["tags", "owner"]])
})

test("after a link write failure, returns refreshed item and link data and reports confirmed metadata progress", async t => {
    const lifetime = scope()
    const confirmedLink = { ...link, link_id: "000000000000000000000004" }
    const requests = []
    t.mock.method(globalThis, "fetch", async (url, options) => {
        const path = pathOf(url)
        requests.push(options.method)
        if (path.endsWith(`/files/${file.id}`)) {
            if (options.method === "PATCH") assert.deepEqual(JSON.parse(options.body), { tags: [tag] })
            return Response.json(changed)
        }
        if (options.method === "POST") {
            assert.deepEqual(JSON.parse(options.body), {
                item_a_type: "file", item_a_id: file.id, item_b_type: link.item_type, item_b_id: link.item_id,
            })
            return Response.json({ detail: "Response uncertain" }, { status: 503 })
        }
        return Response.json(requests.includes("POST") ? [confirmedLink] : [])
    })
    assert.deepEqual(await management.saveFileChanges(file.id, { metadata: { tags: [tag] }, links: [link] }, lifetime), {
        saved: false, stage: "links", metadataSaved: true, file: changed, links: [confirmedLink],
    })
    assert.deepEqual(requests, ["PATCH", "GET", "POST", "GET", "GET"])
    assert.deepEqual(lifetime.invalidated, [["library", "owner"], ["tags", "owner"]])
})

test("a stale save cannot dispatch links, re-read editor data or refresh another session", async t => {
    const lifetime = scope()
    const fetch = t.mock.method(globalThis, "fetch", async () => {
        lifetime.controller.abort()
        return Response.json(changed)
    })
    await assert.rejects(management.saveFileChanges(file.id, { metadata: { title: changed.title }, links: [link] }, lifetime), { name: "AbortError" })
    assert.equal(fetch.mock.callCount(), 1)
    assert.deepEqual(lifetime.invalidated, [])
})

test("reuses the generic typed delete and refreshes the originating account", async t => {
    const lifetime = scope()
    const fetch = t.mock.method(globalThis, "fetch", async (url, options) => {
        assert.ok(pathOf(url).endsWith(`/files/${file.id}`))
        assert.equal(options.method, "DELETE")
        assert.equal(options.signal, lifetime.session.signal)
        return Response.json({ deleted: 1 })
    })
    assert.deepEqual(await management.deleteManagedFile(file.id, lifetime), { deleted: true })
    assert.equal(fetch.mock.callCount(), 1)
    assert.deepEqual(lifetime.invalidated, [["library", "owner"], ["tags", "owner"]])
})
