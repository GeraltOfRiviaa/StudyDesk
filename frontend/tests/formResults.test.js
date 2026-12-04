import assert from "node:assert/strict"
import { after, before, test } from "node:test"
import { QueryClient, QueryObserver } from "@tanstack/react-query"
import { createServer } from "vite"

const formId = "000000000000000000000001"
const resultId = "000000000000000000000002"
const olderId = "000000000000000000000003"
const recentId = "000000000000000000000004"
const date = "2026-01-03T10:00:00Z"
const summary = { id: resultId, form_id: formId, earned_points: 1, max_points: 3, score: 33.33, finish_time: 65, created_at: date }
const question = {
    id: 21, title: "Which answers apply?", input_type: "multiple_choice",
    options: [{ id: 7, answer: "First", description: null }, { id: 3, answer: "Second", description: "A detail" }],
    selected_option_ids: [3], correct_options: [7], earned_points: 0, max_points: 1,
}
let server, api, results, history

before(async () => {
    server = await createServer({ server: { middlewareMode: true, watch: null, ws: false }, appType: "custom" })
    api = await server.ssrLoadModule("/src/api/formsApi.js")
    results = await server.ssrLoadModule("/src/lib/formResults.js")
    history = await server.ssrLoadModule("/src/hooks/useFormResults.js")
})
after(async () => server?.close())

test("reads history and detail and requires a confirmed DELETE with the exact revision", async t => {
    const calls = []
    const { signal } = new AbortController()
    let deleteStatus = 204
    t.mock.method(globalThis, "fetch", async (url, options) => {
        assert.equal(options.credentials, "include")
        assert.equal(options.signal, signal)
        const path = new URL(url, "http://fixture")
        calls.push([options.method, path.pathname, Object.fromEntries(path.searchParams)])
        if (options.method === "DELETE") return new Response(null, { status: deleteStatus })
        return Response.json(summary)
    })
    const cursor = "page+/=?"
    const path = `/forms/${formId}/responses`
    await api.listFormResults(formId, { cursor, signal })
    await api.getFormResult(formId, resultId, { signal })
    await api.resetFormResults(formId, 0, { signal })
    deleteStatus = 200
    await assert.rejects(api.resetFormResults(formId, 0, { signal }), /Unconfirmed/)
    await assert.rejects(api.resetFormResults(formId, Number.MAX_SAFE_INTEGER + 1, { signal }), RangeError)
    assert.deepEqual(calls, [
        ["GET", path, { limit: "100", cursor }],
        ["GET", path + "/" + resultId, {}],
        ["DELETE", path, { expected_results_revision: "0" }],
        ["DELETE", path, { expected_results_revision: "0" }],
    ])
})

test("uses saved totals with or without a question breakdown and supports legacy nulls", () => {
    const result = results.readFormResult({ ...summary, questions: [question], answers: [] }, formId, resultId)
    assert.equal(result.score, summary.score)
    assert.deepEqual(result.questions[0].selected_option_ids, [3])
    assert.deepEqual(result.questions[0].correct_options, [7])
    assert.equal(result.questions[0].earned_points, 0)
    const legacy = { ...summary, earned_points: null, max_points: null, finish_time: null, questions: null }
    assert.deepEqual(results.readFormResult(legacy, formId, resultId), legacy)
    assert.equal(results.readFormResult({ ...summary, questions: [{}] }, formId, resultId).questions, null)
    assert.throws(() => results.readFormResult(summary, formId, olderId))
})

test("feedback applies four exact score bands", () => {
    for (const [low, high] of [[0, 49.99], [50, 74.99], [75, 89.99], [90, 100]]) {
        assert.equal(results.scoreFeedback(low), results.scoreFeedback(high))
    }
    assert.equal(new Set([0, 50, 75, 90].map(results.scoreFeedback)).size, 4)
})

test("summary cards separate fully correct answers, partial answers and skipped questions", () => {
    const make = (selected_option_ids, correct_options) => ({ selected_option_ids, correct_options })
    assert.deepEqual(results.countResultQuestions([
        make([2, 1], [1, 2]), make([1], [1, 2]), make([1, 2, 3], [1, 2]), make([], [2]),
    ]), { correct: 1, mistakes: 2, unanswered: 1 })
})

test("statistics include all unique history rows and order tied times by ID", () => {
    const recent = { ...summary, id: recentId, score: 100 }
    const older = { ...summary, id: olderId, score: 0, created_at: "2026-01-01T10:00:00Z", earned_points: null, max_points: null }
    const rows = results.uniqueFormResults([{ items: [recent, summary] }, { items: [summary, older] }])
    assert.deepEqual(rows.map(row => row.id), [recentId, resultId, olderId])
    const stats = results.resultStatistics(rows)
    assert.equal(stats.count, 3)
    assert.equal(stats.average, (100 + 33.33) / 3)
    assert.equal(stats.best, 100)
    assert.deepEqual(stats.progression.map(row => row.id), [olderId, resultId, recentId])
    assert.equal(results.resultStatistics([]), null)
})

test("history rejects stale continuations and stops on repeated or missing cursors", async t => {
    const first = { items: [summary], has_more: true, next_cursor: "next", results_revision: 3 }
    let response = () => Response.json(first)
    t.mock.method(globalThis, "fetch", async () => response())
    const { signal } = new AbortController()
    const page = await history.fetchResultPage(formId, null, signal)
    const next = history.nextResultPage(page, [null])
    assert.deepEqual(next, { cursor: "next", revision: 3 })
    assert.equal(history.nextResultPage(page, [null, next]), undefined)
    assert.equal(history.nextResultPage({ ...page, next_cursor: null }, [null]), undefined)
    response = () => Response.json({ ...first, results_revision: 4 })
    await assert.rejects(history.fetchResultPage(formId, next, signal), /history changed/)
    response = () => Response.json({ detail: "Invalid cursor" }, { status: 422 })
    await assert.rejects(history.fetchResultPage(formId, next, signal), /cursor was rejected/)
})

test("refresh clears old detail data and reloads an active history from its first page only", async () => {
    const client = new QueryClient()
    const account = { userId: "owner", signal: new AbortController().signal }
    const root = ["form-results", account.userId, formId]
    client.setQueryData([...root, "detail", resultId], summary)
    client.setQueryData(["form-results", "other", formId, "detail", resultId], summary)
    const key = [...root, "history", 0]
    client.setQueryData(key, ["old history"])
    let fetches = 0
    const unsubscribe = new QueryObserver(client, {
        queryKey: key, queryFn: async () => { fetches++; return ["first page"] }, staleTime: Infinity,
    }).subscribe(() => {})
    try {
        await history.refreshFormResults(client, account, formId)
        assert.equal(fetches, 1)
        assert.deepEqual(client.getQueryData(key), ["first page"])
        assert.equal(client.getQueryData([...root, "detail", resultId]), undefined)
        assert.deepEqual(client.getQueryData(["form-results", "other", formId, "detail", resultId]), summary)
    } finally {
        unsubscribe()
        client.clear()
    }
})
