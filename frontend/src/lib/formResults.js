import { z } from "zod"
import { MAX_ENTRY_ID, MAX_OPTIONS, MAX_QUESTIONS } from "@/lib/questionBuilder"

const objectId = z.string().regex(/^[a-f\d]{24}$/i)
const entryId = z.number().int().min(1).max(MAX_ENTRY_ID)
const nonnegativeInt = z.number().int().nonnegative()
const summary = z.object({
    id: objectId,
    form_id: objectId,
    earned_points: nonnegativeInt.nullable(),
    max_points: nonnegativeInt.nullable(),
    score: z.number().min(0).max(100),
    finish_time: nonnegativeInt.nullable(),
    created_at: z.iso.datetime({ offset: true }),
}).refine(result => result.earned_points === null || result.max_points === null || result.earned_points <= result.max_points)

const reviewQuestions = z.array(z.object({
    id: entryId,
    title: z.string(),
    input_type: z.enum(["single_choice", "multiple_choice", "true_false"]),
    options: z.array(z.object({ id: entryId, answer: z.string(), description: z.string().nullable() })).min(2).max(MAX_OPTIONS),
    selected_option_ids: z.array(entryId).max(MAX_OPTIONS),
    correct_options: z.array(entryId).max(MAX_OPTIONS),
    earned_points: nonnegativeInt,
    max_points: nonnegativeInt,
})).min(1).max(MAX_QUESTIONS)

const historyPage = z.object({
    items: z.array(summary),
    has_more: z.boolean(),
    next_cursor: z.string().nullable(),
    // The API uses a BSON Int64. Browse any valid page but reject writes with an imprecise revision.
    results_revision: z.number().nonnegative().refine(Number.isInteger),
})

export function readFormResult(data, formId, responseId) {
    const result = summary.parse(data)
    if (result.form_id !== formId || result.id !== responseId) throw new Error("Unexpected form result")
    // A result can retain its original totals even when its question breakdown is unavailable.
    const details = reviewQuestions.safeParse(data.questions)
    return { ...result, questions: details.success ? details.data : null }
}

export function readResultPage(data, formId) {
    const page = historyPage.parse(data)
    if (page.items.some(item => item.form_id !== formId)) throw new Error("Unexpected result history")
    return page
}

export function uniqueFormResults(pages) {
    const rows = new Map()
    for (const { items } of pages) {
        for (const result of items) {
            if (!rows.has(result.id)) rows.set(result.id, result)
        }
    }
    return [...rows.values()]
}

export function resultStatistics(results) {
    if (!results.length) return null
    // Match the history's date and ID tie-break, reversed for chronological display.
    const progression = results.map(result => ({ ...result, time: Date.parse(result.created_at) }))
        .sort((a, b) => a.time - b.time || a.id.localeCompare(b.id))
    let sum = 0
    let best = 0
    for (const { score } of progression) {
        sum += score
        best = Math.max(best, score)
    }
    return { count: progression.length, average: sum / progression.length, best, progression }
}

const feedback = [
    { title: "Excellent work!", text: "You have a strong grasp of this material." },
    { title: "Good progress!", text: "Review the questions where you missed points." },
    { title: "Keep going!", text: "You still have some things to work on. Go back, review your notes, and come back." },
    { title: "Keep practicing!", text: "Take another look at the material and try again when you’re ready." },
]

export function scoreFeedback(score) {
    if (score >= 90) return feedback[0]
    if (score >= 75) return feedback[1]
    if (score >= 50) return feedback[2]
    return feedback[3]
}

export function countResultQuestions(questions) {
    const counts = { correct: 0, mistakes: 0, unanswered: 0 }
    for (const { selected_option_ids: selected, correct_options: correct } of questions) {
        if (!selected.length) counts.unanswered++
        // Partial points do not make a multiple-choice answer fully correct.
        else if (selected.length === correct.length && selected.every(id => correct.includes(id))) counts.correct++
        else counts.mistakes++
    }
    return counts
}

const numberFormat = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 })
const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" })
export const formatResultScore = score => `${numberFormat.format(score)}%`
export const formatResultDate = date => dateFormat.format(new Date(date))
