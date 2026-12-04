import { z } from "zod"
import { MAX_ENTRY_ID, MAX_OPTIONS, MAX_QUESTIONS } from "@/lib/questionBuilder"

const objectId = z.string().regex(/^[a-f\d]{24}$/i)
const entryId = z.number().int().min(1).max(MAX_ENTRY_ID)
const timestamp = z.iso.datetime({ offset: true })
const startedAttempt = z.object({
    attempt_id: objectId,
    form_id: objectId,
    title: z.string(),
    description: z.string().nullable(),
    questions_version: entryId,
    started_at: timestamp,
    deadline: timestamp.nullable(),
    expires_at: timestamp,
    questions: z.array(z.object({
        id: entryId,
        title: z.string(),
        input_type: z.enum(["single_choice", "multiple_choice", "true_false"]),
        options: z.array(z.object({ id: entryId, answer: z.string(), description: z.string().nullable() })).min(2).max(MAX_OPTIONS),
    })).min(1).max(MAX_QUESTIONS),
})
const completion = z.object({
    id: objectId,
    form_id: objectId,
    earned_points: z.number().int().nonnegative(),
    max_points: z.number().int().positive(),
    score: z.number().min(0).max(100),
    finish_time: z.number().int().nonnegative(),
})

export function readStartedAttempt(data, formId, sentAt, receivedAt) {
    const attempt = startedAttempt.parse(data)
    if (attempt.form_id !== formId) throw new Error("Start returned a different form")
    // The server started somewhere between dispatch and receipt. The midpoint estimates that
    // instant on the browser's monotonic clock without using the browser's wall-clock offset.
    const start = sentAt + (receivedAt - sentAt) / 2
    const started = Date.parse(attempt.started_at)
    const expiry = Date.parse(attempt.expires_at) - started
    const duration = attempt.deadline === null ? null : Date.parse(attempt.deadline) - started
    if (expiry <= 0 || (duration !== null && (duration <= 0 || duration > expiry))) {
        throw new Error("Start returned invalid timing")
    }
    return { attempt, deadlineAt: duration === null ? null : start + duration }
}

export function readCompletion(data, formId, attemptId) {
    // Keep only summary fields. The submission response also contains the detailed review.
    const result = completion.parse(data)
    if (result.form_id !== formId || result.id !== attemptId || result.earned_points > result.max_points) {
        throw new Error("Submission returned an invalid result")
    }
    return result
}

export function testAnswers(questions, selections) {
    return questions.flatMap(question => {
        const selected = selections[question.id] ?? []
        const optionIds = question.options.filter(option => selected.includes(option.id)).map(option => option.id)
        return optionIds.length ? [{ question_id: question.id, option_ids: optionIds }] : []
    })
}

export function formatTestTime(totalSeconds) {
    const minutes = Math.floor(totalSeconds / 60)
    const seconds = String(totalSeconds % 60).padStart(2, "0")
    const hours = Math.floor(minutes / 60)
    return hours ? `${hours}:${String(minutes % 60).padStart(2, "0")}:${seconds}` : `${minutes}:${seconds}`
}
