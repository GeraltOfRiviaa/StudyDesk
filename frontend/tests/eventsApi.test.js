import assert from "node:assert/strict"
import { after, before, test } from "node:test"
import { QueryClient, QueryObserver } from "@tanstack/react-query"
import { createServer } from "vite"

let server, eventsApi, runModalWrite
before(async () => {
    server = await createServer({ server: { middlewareMode: true, watch: null, ws: false }, appType: "custom" })
    const [events, modalWork] = await Promise.all([
        server.ssrLoadModule("/src/api/eventsApi.js"),
        server.ssrLoadModule("/src/hooks/useModalWork.js"),
    ])
    eventsApi = events
    runModalWrite = modalWork.runModalWrite
})
after(async () => server?.close())

test("Events CRUD uses the authenticated client, encoded paths, and cancellation signal", async t => {
    const { signal } = new AbortController()
    const id = "series/id"
    const path = "/events/series%2Fid"
    const fields = { title: "Study group", start_time: "2035-02-01T10:00:00Z", duration_minutes: 60, timezone: "UTC" }
    const patch = { description: null, repetition: null, exceptions: [] }
    const requests = []
    t.mock.method(globalThis, "fetch", async (url, options) => {
        assert.equal(options.credentials, "include")
        assert.equal(options.signal, signal)
        requests.push([new URL(url, "http://fixture").pathname, options.method, options.body ? JSON.parse(options.body) : undefined])
        if (options.method === "POST") return Response.json({ inserted_id: id }, { status: 201 })
        if (options.method === "DELETE") return Response.json({ deleted: 1 })
        return Response.json({ id, ...fields, ...(options.method === "PATCH" ? patch : {}) })
    })

    assert.deepEqual(await eventsApi.createEvent(fields, { signal }), { inserted_id: id })
    assert.deepEqual(await eventsApi.getEvent(id, { signal }), { id, ...fields })
    assert.deepEqual(await eventsApi.updateEvent(id, patch, { signal }), { id, ...fields, ...patch })
    assert.deepEqual(await eventsApi.deleteEvent(id, { signal }), { deleted: 1 })
    assert.deepEqual(requests, [
        ["/events/", "POST", fields], [path, "GET", undefined], [path, "PATCH", patch], [path, "DELETE", undefined],
    ])
})

test("Event writes through the shared modal lifecycle refresh the current owner's queries", async t => {
    const session = { userId: "owner", signal: new AbortController().signal }
    const queryClient = new QueryClient()
    t.after(() => queryClient.clear())
    const keys = [
        ["library", "owner", { collections: ["events"] }], ["tags", "owner", "library"],
        ["library", "other", { collections: ["events"] }], ["tags", "other", "library"],
        ["library", "owner", "item-preview", "event", "event-id"],
        ["library", "owner", "item-preview", "event", "event-id", "next-occurrence"],
        ["library", "other", "item-preview", "event", "event-id", "next-occurrence"],
    ]
    const confirmed = Response.json({ id: "event-id", title: "New title" })
    const uncertain = Response.json({ detail: "Could not confirm the event update" }, { status: 503 })
    let response = confirmed
    t.mock.method(globalThis, "fetch", async (_, { signal }) => {
        assert.equal(signal, session.signal)
        return response
    })
    const write = () => runModalWrite(signal => eventsApi.updateEvent("event-id", { title: "New title" }, { signal }), {
        signal: new AbortController().signal, session, queryClient,
    })

    keys.forEach(key => queryClient.setQueryData(key, []))
    assert.equal((await write()).title, "New title")
    assert.deepEqual(keys.map(key => queryClient.getQueryState(key).isInvalidated), [true, true, false, false, true, true, false])

    keys.forEach(key => queryClient.setQueryData(key, []))
    response = uncertain
    await assert.rejects(write, error => error === uncertain)
    assert.deepEqual(keys.map(key => queryClient.getQueryState(key).isInvalidated), [true, true, false, false, true, true, false])
})

test("occurrence requests preserve bounded cursors and serialize tag modes for calendar callers", async t => {
    const signal = new AbortController().signal
    const bounds = { rangeStart: "2026-03-01T00:00:00Z", rangeEnd: "2026-04-01T00:00:00Z", signal }
    const reads = []
    t.mock.method(globalThis, "fetch", async (url, options) => {
        assert.equal(options.signal, signal)
        assert.equal(options.cache, "no-store")
        reads.push(new URL(url, "http://fixture").searchParams)
        return Response.json([], { headers: { "X-Has-More": "false" } })
    })
    await eventsApi.fetchEventOccurrences({ ...bounds, tags: ["first", "second"], match: "exact", cursor: "next" })
    await eventsApi.fetchEventOccurrences({ ...bounds, match: "none" })
    await eventsApi.fetchEventOccurrences(bounds)
    assert.deepEqual(reads[0].getAll("tags"), ["first", "second"])
    assert.equal(reads[0].get("limit"), "250")
    assert.equal(reads[0].get("match"), "exact")
    assert.equal(reads[0].get("cursor"), "next")
    assert.equal(reads[1].get("match"), "none")
    assert.equal(reads[2].has("match"), false)
})

test("an event write cancels and restarts an in-flight calendar first load", async t => {
    const client = new QueryClient()
    const session = { userId: "owner", version: 1, signal: new AbortController().signal }
    const queryKey = ["library", session.userId, "calendar", session.version, "UTC", "2026-03-01", [], null]
    let firstSignal, release
    const observer = new QueryObserver(client, {
        queryKey,
        queryFn: ({ signal }) => {
            if (firstSignal) return Promise.resolve(["fresh"])
            firstSignal = signal
            return new Promise(resolve => { release = resolve })
        },
    })
    let resolveRefresh
    const refreshed = new Promise(resolve => { resolveRefresh = resolve })
    const unsubscribe = observer.subscribe(result => { if (result.isSuccess) resolveRefresh(result.data) })
    t.after(() => { unsubscribe(); client.clear() })
    await runModalWrite(async () => {}, { signal: session.signal, session, queryClient: client })
    assert.equal(firstSignal.aborted, true)
    assert.deepEqual(await refreshed, ["fresh"])
    release(["stale"])
    assert.deepEqual(client.getQueryData(queryKey), ["fresh"])
})

test("occurrence exceptions send encoded local dates with PUT and DELETE", async t => {
    const { signal } = new AbortController()
    const methods = []
    t.mock.method(globalThis, "fetch", async (url, options) => {
        assert.equal(new URL(url, "http://fixture").pathname, "/events/series%2Fid/exceptions/2026-01-05")
        assert.equal(options.signal, signal)
        assert.equal(options.credentials, "include")
        assert.equal(options.body, undefined)
        methods.push(options.method)
        return Response.json({ exceptions: options.method === "PUT" ? ["2026-01-05"] : [] })
    })
    assert.deepEqual(await eventsApi.excludeOccurrence("series/id", "2026-01-05", { signal }), { exceptions: ["2026-01-05"] })
    assert.deepEqual(await eventsApi.restoreOccurrence("series/id", "2026-01-05", { signal }), { exceptions: [] })
    assert.deepEqual(methods, ["PUT", "DELETE"])
})
