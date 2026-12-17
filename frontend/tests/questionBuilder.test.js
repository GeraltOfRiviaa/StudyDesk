import assert from "node:assert/strict"
import { after, before, test } from "node:test"
import { createServer } from "vite"
import {
    changeQuestionType, createQuestionIds, MAX_ENTRY_ID, MAX_OPTIONS, MAX_QUESTIONS,
    moveFormEntry, questionPayload, sameQuestions, validateQuestions,
} from "../src/lib/questionBuilder.js"

const id = "000000000000000000000001"
const question = {
    id: 8, title: "Which answer?", input_type: "single_choice", correct_options: [4],
    options: [{ id: 9, answer: "First", description: null }, { id: 4, answer: "Second", description: null }],
}
const base = { id, title: "Study form", questions: [question], questions_version: 1 }
const request = { expected_questions_version: 1, questions: [{ ...question, title: "Updated question" }], confirm: false }
const committed = { ...base, questions: request.questions, questions_version: 2 }
let server, saveQuestions, checkQuestionSave

before(async () => {
    server = await createServer({ server: { middlewareMode: true, watch: null, ws: false }, appType: "custom" })
    const save = await server.ssrLoadModule("/src/hooks/useQuestionSave.js")
    saveQuestions = save.saveQuestions
    checkQuestionSave = save.checkQuestionSave
})
after(async () => server?.close())

test("builder validation accepts empty forms and checks the backend's question and option limits", () => {
    const validate = patch => validateQuestions([{ ...question, ...patch }])
    assert.equal(validateQuestions([]), null)
    assert.equal(validate({ title: "📚".repeat(300) }), null)
    for (const patch of [
        { id: "8" }, { id: MAX_ENTRY_ID + 1 }, { id: 0 }, { title: " \u2003" }, { title: "📚".repeat(301) },
        { input_type: "typed_answer" }, { correct_options: [] }, { correct_options: [4, 9] },
        { correct_options: [88] }, { input_type: "multiple_choice", correct_options: [4, 4] },
        { options: [question.options[0]] },
        { options: [question.options[0], { ...question.options[1], id: 9 }] },
        { options: [{ ...question.options[0], answer: "   " }, question.options[1]] },
        { options: [question.options[0], { ...question.options[1], answer: "📚".repeat(151) }] },
        { options: [question.options[0], { ...question.options[1], description: "x".repeat(601) }] },
    ]) assert.ok(validate(patch), JSON.stringify(patch))
    const options = Array.from({ length: MAX_OPTIONS + 1 }, (_, index) => ({ id: index + 1, answer: "Answer", description: null }))
    assert.ok(validate({ options }))
    assert.equal(validate({ options: options.slice(1) }), null)
    assert.ok(validate({ options: options.slice(1), input_type: "true_false" }))
    assert.equal(validate({ input_type: "true_false" }), null)
    assert.equal(validate({ input_type: "multiple_choice", correct_options: [4, 9] }), null)
    assert.ok(validateQuestions([question, question]))
    const maximum = Array.from({ length: MAX_QUESTIONS }, (_, index) => ({ ...question, id: index + 1 }))
    assert.equal(validateQuestions(maximum), null)
    assert.ok(validateQuestions([...maximum, { ...question, id: MAX_QUESTIONS + 1 }]))
})

test("builder preserves authored order and stable IDs, with separate option ID ranges", () => {
    const ids = createQuestionIds()
    ids.reserve([{ ...question, id: MAX_ENTRY_ID, options: [{ ...question.options[0], id: MAX_ENTRY_ID }, question.options[1]] }])
    assert.equal(ids.question(), 1)
    assert.equal(ids.question(), 2)
    assert.equal(ids.option(1).id, 1)
    assert.equal(ids.option(2).id, 1)
    assert.equal(ids.option(MAX_ENTRY_ID).id, 1)
    assert.equal(ids.option(MAX_ENTRY_ID).id, 2)
    assert.equal(ids.option(MAX_ENTRY_ID).id, 3)
    assert.equal(ids.option(MAX_ENTRY_ID).id, 5)
    const moved = moveFormEntry(question.options, 4, 0)
    assert.deepEqual(moved.map(option => option.id), [4, 9])
    assert.deepEqual(question.options.map(option => option.id), [9, 4])
    const options = [{ ...moved[0], description: "  " }, moved[1]]
    const multiple = { ...question, input_type: "multiple_choice", options, correct_options: [9, 4], created_at: "ignored" }
    const [payload] = questionPayload([multiple])
    assert.deepEqual(payload.correct_options, [4, 9])
    assert.deepEqual(payload.options, moved)
    assert.equal(payload.created_at, undefined)
    assert.ok(sameQuestions([multiple], [payload]))
    assert.ok(!sameQuestions([question], [{ ...question, options: moved }]))
    assert.deepEqual(changeQuestionType(multiple, "true_false").correct_options, [])
    assert.strictEqual(changeQuestionType({ ...multiple, options: [...moved, { id: 10 }] }, "true_false").input_type, "multiple_choice")
    assert.deepEqual(changeQuestionType(question, "true_false").correct_options, [4])
})

test("builder sends authenticated versioned PUTs and distinguishes confirmation, conflicts and validation", async t => {
    const readSignal = new AbortController().signal
    const writeSignal = new AbortController().signal
    const calls = []
    let response = () => Response.json({ detail: { confirmation_required: true, result_count: 7 } }, { status: 409 })
    t.mock.method(globalThis, "fetch", async (url, options) => {
        assert.equal(new URL(url, "http://fixture").pathname, `/forms/${id}/questions`)
        assert.equal(options.method, "PUT")
        assert.equal(options.signal, writeSignal)
        assert.equal(options.credentials, "include")
        calls.push(JSON.parse(options.body))
        return response()
    })
    assert.deepEqual(await saveQuestions(id, request, base, { readSignal, writeSignal }), { kind: "confirm", count: 7 })
    response = () => Response.json(committed)
    assert.deepEqual(await saveQuestions(id, { ...request, confirm: true }, base, { readSignal, writeSignal }), {
        kind: "saved", form: committed,
    })
    assert.deepEqual(calls, [request, { ...request, confirm: true }])
    response = () => Response.json({ detail: { questions_version: 2 } }, { status: 409 })
    assert.deepEqual(await saveQuestions(id, request, base, { readSignal, writeSignal }), { kind: "stale" })
    response = () => Response.json({ detail: [{ type: "text_blank", loc: ["body", "questions", 0], msg: "English diagnostic" }] }, { status: 422 })
    assert.deepEqual(await saveQuestions(id, request, base, { readSignal, writeSignal }), { kind: "rejected", message: "Questions — Enter text that contains characters other than spaces." })
    response = () => Response.json({ detail: "Not found" }, { status: 404 })
    assert.deepEqual(await saveQuestions(id, request, base, { readSignal, writeSignal }), { kind: "missing" })
})

test("uncertain writes read back once and never retransmit the original write automatically", async t => {
    const readSignal = new AbortController().signal
    const writeSignal = new AbortController().signal
    const calls = []
    let current = committed
    let readError = false
    let status = 503
    t.mock.method(globalThis, "fetch", async (url, options) => {
        calls.push(options.method)
        if (options.method === "PUT") {
            assert.equal(options.signal, writeSignal)
            return new Response("broken response", { status })
        }
        assert.equal(options.signal, readSignal)
        assert.equal(new URL(url, "http://fixture").pathname, `/forms/${id}`)
        return readError ? Response.json({}, { status: 503 }) : Response.json(current)
    })
    const save = () => saveQuestions(id, request, base, { readSignal, writeSignal })
    assert.deepEqual(await save(), { kind: "cleanup", form: committed, uncertain: true })
    assert.deepEqual(calls.splice(0), ["PUT", "GET"])
    current = base
    status = 200
    assert.deepEqual(await save(), { kind: "retry", form: base, uncertain: true })
    assert.deepEqual(calls.splice(0), ["PUT", "GET"])
    current = { ...base, questions_version: 3 }
    assert.deepEqual(await save(), { kind: "stale", form: current, uncertain: true })
    assert.deepEqual(calls.splice(0), ["PUT", "GET"])
    readError = true
    assert.deepEqual(await save(), { kind: "unknown", uncertain: true })
    assert.deepEqual(calls.splice(0), ["PUT", "GET"])
    readError = false
    assert.deepEqual(await checkQuestionSave(id, request, base, readSignal), { kind: "stale", form: current })
    assert.deepEqual(calls, ["GET"])
})

test("a disposed editor cancels readback after an in-flight write returns", async t => {
    const controller = new AbortController()
    let writes = 0
    t.mock.method(globalThis, "fetch", async (_url, options) => {
        assert.equal(options.method, "PUT")
        writes++
        controller.abort()
        return Response.json({}, { status: 503 })
    })
    await assert.rejects(saveQuestions(id, request, base, {
        readSignal: controller.signal, writeSignal: new AbortController().signal,
    }), { name: "AbortError" })
    assert.equal(writes, 1)
})
