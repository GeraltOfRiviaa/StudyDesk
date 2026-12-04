import assert from "node:assert/strict"
import { after, before, test } from "node:test"
import { createServer } from "vite"

const formId = "000000000000000000000001"
const attemptId = "000000000000000000000002"
const question = {
    id: 21, title: "Which answers apply?", input_type: "multiple_choice",
    options: [
        { id: 7, answer: "First", description: "An explanation" },
        { id: 3, answer: "Second", description: null },
    ],
}
const rawAttempt = {
    attempt_id: attemptId, form_id: formId, title: "Study form", description: null, questions_version: 2,
    started_at: "2026-01-01T10:00:00Z", deadline: "2026-01-01T10:01:00Z", expires_at: "2026-01-01T10:01:10Z",
    questions: [question, { ...question, id: 11, input_type: "true_false" }],
}
let server, api, testForm

before(async () => {
    server = await createServer({ server: { middlewareMode: true, watch: null, ws: false }, appType: "custom" })
    api = await server.ssrLoadModule("/src/api/formsApi.js")
    testForm = await server.ssrLoadModule("/src/lib/formTest.js")
})
after(async () => server?.close())

test("attempt API uses cookie credentials, the same IDs and only the answer payload", async t => {
    const calls = []
    const { signal } = new AbortController()
    t.mock.method(globalThis, "fetch", async (url, options) => {
        assert.equal(options.credentials, "include")
        assert.equal(options.signal, signal)
        const path = new URL(url, "http://fixture").pathname
        calls.push([options.method, path, options.body && JSON.parse(options.body)])
        if (path.endsWith("/submit")) return Response.json({ id: attemptId }, { status: calls.length < 3 ? 201 : 200 })
        if (options.method === "DELETE") return new Response(null, { status: 204 })
        return Response.json(rawAttempt, { status: 201 })
    })
    const startPath = `/forms/${formId}/attempts`
    const attemptPath = `${startPath}/${attemptId}`
    const answers = [{ question_id: 21, option_ids: [7] }]
    assert.deepEqual(await api.startFormAttempt(formId, { signal }), rawAttempt)
    assert.deepEqual(await api.submitFormAttempt(formId, attemptId, answers, { signal }), { id: attemptId })
    assert.deepEqual(await api.submitFormAttempt(formId, attemptId, answers, { signal }), { id: attemptId })
    assert.equal(await api.abandonFormAttempt(formId, attemptId, { signal }), null)
    assert.deepEqual(calls, [
        ["POST", startPath, undefined],
        ["POST", attemptPath + "/submit", { answers }],
        ["POST", attemptPath + "/submit", { answers }],
        ["DELETE", attemptPath, undefined],
    ])
})

test("the test uses the server order and deadline, excludes the grace period and leaves untimed tests without a countdown", () => {
    const { attempt, deadlineAt } = testForm.readStartedAttempt({
        ...rawAttempt, questions: [{ ...question, correct_options: [7] }, rawAttempt.questions[1]],
    }, formId, 120, 520)
    assert.equal(deadlineAt, 60_320)
    assert.deepEqual(attempt.questions.map(q => q.id), [21, 11])
    assert.deepEqual(attempt.questions[0].options.map(option => option.id), [7, 3])
    assert.equal(attempt.questions[0].correct_options, undefined)
    assert.equal(testForm.readStartedAttempt({ ...rawAttempt, deadline: null }, formId, 10, 20).deadlineAt, null)
    assert.throws(() => testForm.readStartedAttempt({ ...rawAttempt, expires_at: rawAttempt.started_at }, formId, 10, 20))
    assert.throws(() => testForm.readStartedAttempt(rawAttempt, attemptId, 10, 20))
})

test("answers use stable integer IDs, omit blanks and preserve the original snapshot", () => {
    const selections = { 21: [3, 7], 11: [] }
    const answers = testForm.testAnswers(rawAttempt.questions, selections)
    selections[21].push(99)
    selections[11] = [3]
    assert.deepEqual(answers, [{ question_id: 21, option_ids: [7, 3] }])
    assert.deepEqual(testForm.testAnswers(rawAttempt.questions, {}), [])
})

test("the completion summary keeps server totals and drops review details", () => {
    const totals = { id: attemptId, form_id: formId, earned_points: 1, max_points: 3, score: 33.33, finish_time: 65 }
    assert.deepEqual(testForm.readCompletion({ ...totals, questions: [question], answers: [] }, formId, attemptId), totals)
    assert.throws(() => testForm.readCompletion({ ...totals, id: formId }, formId, attemptId))
    assert.throws(() => testForm.readCompletion({ ...totals, score: null }, formId, attemptId))
    assert.equal(testForm.formatTestTime(65), "1:05")
    assert.equal(testForm.formatTestTime(3605), "1:00:05")
})
