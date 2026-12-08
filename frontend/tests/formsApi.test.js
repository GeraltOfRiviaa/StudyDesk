import assert from "node:assert/strict"
import { after, before, test } from "node:test"
import { createServer } from "vite"

let server, api, metadata, management, runModalWrite
before(async () => {
    server = await createServer({ server: { middlewareMode: true, watch: null, ws: false }, appType: "custom" })
    const [formsApi, formMetadata, formManagement, modalWork] = await Promise.all([
        server.ssrLoadModule("/src/api/formsApi.js"),
        server.ssrLoadModule("/src/lib/formMetadata.js"),
        server.ssrLoadModule("/src/hooks/useFormManagement.js"),
        server.ssrLoadModule("/src/hooks/useModalWork.js"),
    ])
    api = formsApi
    metadata = formMetadata
    management = formManagement
    runModalWrite = modalWork.runModalWrite
})
after(async () => server?.close())

const formId = "000000000000000000000001"
const linkA = { item_type: "note", item_id: "000000000000000000000002", title: "First note" }
const linkB = { item_type: "note", item_id: "000000000000000000000003", title: "Second note" }
const saved = { id: formId, title: "Study form", description: "Details", time_to_finish: 75, tags: [linkA.item_id] }
const formPath = `/forms/${formId}`
const linksPath = `/links/form/${formId}`
const pathOf = url => new URL(url, "http://fixture").pathname

function scope() {
    const account = new AbortController()
    const modal = new AbortController()
    const session = { userId: "owner", signal: account.signal }
    const signal = AbortSignal.any([modal.signal, session.signal])
    const invalidated = []
    const queryClient = { cancelQueries: () => {}, invalidateQueries: ({ queryKey }) => invalidated.push(queryKey) }
    return {
        signal, account, modal, invalidated,
        write: request => runModalWrite(request, { signal, session, queryClient }),
    }
}

test("Forms API preserves credentials, signals, optional clears and typed endpoint paths", async t => {
    const { signal } = new AbortController()
    const requests = []
    t.mock.method(globalThis, "fetch", async (url, options) => {
        assert.equal(options.credentials, "include")
        assert.equal(options.signal, signal)
        requests.push([pathOf(url), options.method, options.body ? JSON.parse(options.body) : undefined])
        if (options.method === "POST") return Response.json({ inserted_id: formId }, { status: 201 })
        if (options.method === "DELETE") return Response.json({ deleted: 1 })
        return Response.json(saved)
    })
    const fields = metadata.formDefaults(saved)
    const body = metadata.formMetadata(fields)
    const cleared = { description: null, time_to_finish: null, tags: [] }
    assert.deepEqual(await api.createForm(body, { signal }), { inserted_id: formId })
    await api.getForm(formId, { signal })
    await api.updateForm(formId, cleared, { signal })
    assert.deepEqual(await api.deleteForm(formId, { signal }), { deleted: 1 })
    assert.deepEqual(requests, [
        ["/forms/", "POST", { title: saved.title, description: saved.description, tags: saved.tags, time_to_finish: 75 }],
        [formPath, "GET", undefined],
        [formPath, "PATCH", cleared],
        [formPath, "DELETE", undefined],
    ])
})

test("validates exact second bounds and sends only meaningful metadata changes", () => {
    const existing = metadata.formDefaults(saved)
    const schema = metadata.FormMetadataSchema
    assert.deepEqual([existing.minutes, existing.seconds], ["1", "15"])
    assert.deepEqual(metadata.metadataPatch(existing, saved), {})
    assert.deepEqual(metadata.metadataPatch({ ...existing, minutes: "", seconds: "", tags: [], description: " " }, saved), {
        tags: [], description: null, time_to_finish: null,
    })
    for (const [minutes, seconds, expected] of [["", "", null], ["", "1", 1], ["600", "0", 36000], ["3", "", 180]]) {
        const draft = { ...existing, minutes, seconds }
        assert.equal(schema.safeParse(draft).success, true)
        assert.equal(metadata.formMetadata(draft).time_to_finish, expected)
    }
    for (const [minutes, seconds] of [["0", "0"], ["600", "1"], ["2", "60"], ["1.5", "0"], ["1e2", ""], ["-1", "59"]]) {
        assert.equal(schema.safeParse({ ...existing, minutes, seconds }).success, false, `${minutes}:${seconds}`)
    }
    for (const invalid of [{ title: " " }, { title: "🎓".repeat(151) }, { description: "x".repeat(601) }, { tags: Array(101).fill(formId) }]) {
        assert.equal(schema.safeParse({ ...existing, ...invalid }).success, false)
    }
    assert.equal(schema.safeParse({ ...existing, title: "🎓".repeat(150) }).success, true)
})

test("a confirmed create keeps its ID after partial link failure and refreshes the originating account", async t => {
    const current = scope()
    const seen = []
    t.mock.method(globalThis, "fetch", async (url, options) => {
        seen.push([pathOf(url), options.method])
        if (pathOf(url) === "/forms/") return Response.json({ inserted_id: formId }, { status: 201 })
        if (pathOf(url) === linksPath) return Response.json([])
        const item = JSON.parse(options.body)
        assert.equal(item.item_a_id, formId)
        if (item.item_b_id === linkA.item_id) return Response.json({}, { status: 201 })
        return Response.json({ detail: "Interrupted" }, { status: 503 })
    })
    assert.deepEqual(await management.createFormWithLinks({ title: "Quiz" }, [linkA, linkB], current), { id: formId, linksSaved: false })
    assert.deepEqual(seen, [["/forms/", "POST"], [linksPath, "GET"], ["/links/", "POST"], ["/links/", "POST"]])
    assert.deepEqual(current.invalidated, [["library", "owner"], ["tags", "owner"]])
    assert.deepEqual(metadata.rebaseFormLinks([linkA], [], [linkA, linkB]), [linkA, linkB])
})

test("an uncertain create never starts link writes or repeats the POST", async t => {
    const current = scope()
    const requests = []
    t.mock.method(globalThis, "fetch", async (url, options) => {
        requests.push([pathOf(url), options.method])
        return Response.json({ detail: "Service unavailable" }, { status: 503 })
    })
    await assert.rejects(management.createFormWithLinks({ title: "Quiz" }, [linkA], current),
        error => error.status === 503 && !management.definiteCreateFailure(error))
    assert.equal(management.definiteCreateFailure(new Response(null, { status: 422 })), true)
    assert.deepEqual(requests, [["/forms/", "POST"]])
    assert.deepEqual(current.invalidated, [["library", "owner"], ["tags", "owner"]])
})

test("an uncertain PATCH rereads metadata and leaves pending link edits for deliberate retry", async t => {
    const current = scope()
    const updated = { ...saved, time_to_finish: null }
    const requests = []
    t.mock.method(globalThis, "fetch", async (url, options) => {
        requests.push([pathOf(url), options.method])
        if (options.method === "PATCH") return Response.json({ detail: "Refresh before retrying." }, { status: 503 })
        return Response.json(updated)
    })
    assert.deepEqual(await management.saveFormChanges(formId, { metadata: { time_to_finish: null }, links: [linkA] }, current), {
        saved: false, stage: "metadata", form: updated,
    })
    assert.deepEqual(requests, [[formPath, "PATCH"], [formPath, "GET"]])
    assert.deepEqual(current.invalidated, [["library", "owner"], ["tags", "owner"]])
})

test("a failed link write preserves confirmed metadata and rebases only the outstanding link changes", async t => {
    const current = scope()
    const newLink = { item_type: "file", item_id: formId, title: "Added elsewhere" }
    const afterPatch = { ...saved, title: "Renamed" }
    let reads = 0
    t.mock.method(globalThis, "fetch", async (url, options) => {
        if (options.method === "PATCH") return Response.json(afterPatch)
        if (options.method === "POST") return Response.json({ detail: "Unconfirmed link" }, { status: 503 })
        assert.equal(pathOf(url), linksPath)
        reads++
        return Response.json(reads === 1 ? [linkA] : [linkA, newLink])
    })
    const changes = { metadata: { title: "Renamed" }, links: [linkB] }
    const result = await management.saveFormChanges(formId, changes, current)
    assert.deepEqual(result, { saved: false, stage: "links", form: afterPatch, links: [linkA, newLink] })
    assert.deepEqual(metadata.rebaseFormLinks(result.links, [linkA], [linkB]), [newLink, linkB])
})

test("uncertain deletion distinguishes a missing form from an unavailable readback", async t => {
    const current = scope()
    let readStatus = 404
    t.mock.method(globalThis, "fetch", async (url, options) => {
        assert.equal(pathOf(url), formPath)
        return Response.json({ detail: "Unknown" }, { status: options.method === "DELETE" ? 503 : readStatus })
    })
    assert.deepEqual(await management.removeManagedForm(formId, current), { form: undefined, missing: true, links: undefined })
    readStatus = 503
    assert.deepEqual(await management.removeManagedForm(formId, current), { form: undefined, missing: false, links: undefined })
})

test("session teardown prevents follow-up writes and cache refresh", async t => {
    const current = scope()
    t.mock.method(globalThis, "fetch", async (url, options) => {
        assert.equal(options.method, "PATCH")
        assert.equal(pathOf(url), formPath)
        current.account.abort()
        return Response.json(saved)
    })
    await assert.rejects(management.saveFormChanges(formId, { metadata: { title: "Updated" }, links: [linkA] }, current),
        { name: "AbortError" })
    assert.deepEqual(current.invalidated, [])
})

test("closing the modal during a confirmed create stops link writes while still refreshing Library", async t => {
    const current = scope()
    t.mock.method(globalThis, "fetch", async (url, options) => {
        assert.equal(pathOf(url), "/forms/")
        assert.equal(options.method, "POST")
        current.modal.abort()
        return Response.json({ inserted_id: formId }, { status: 201 })
    })
    await assert.rejects(management.createFormWithLinks({ title: "Quiz" }, [linkA], current), { name: "AbortError" })
    assert.deepEqual(current.invalidated, [["library", "owner"], ["tags", "owner"]])
})
