// Keep these limits aligned with backend/models/types.py and backend/models/form.py.
export const MAX_QUESTIONS = 500
export const MAX_OPTIONS = 10
export const MAX_ENTRY_ID = 2 ** 31 - 1
export const QUESTION_TYPES = {
    single_choice: "Single choice",
    multiple_choice: "Multiple choice",
    true_false: "True / false",
}

const isEntryId = id => Number.isInteger(id) && id > 0 && id <= MAX_ENTRY_ID
// Count Unicode code points like Python, including astral characters counted as a single character.
const length = text => Array.from(text).length
function isBlank(text) {
    // Python also trims the four ASCII information separators.
    for (const char of text) {
        const code = char.codePointAt(0)
        if (!/\p{White_Space}/u.test(char) && (code < 28 || code > 31)) return false
    }
    return true
}

export function questionPayload(questions) {
    return questions.map(({ id, title, input_type, options, correct_options }) => ({
        id, title, input_type,
        options: options.map(({ id, answer, description }) => ({
            id, answer, description: description == null || isBlank(description) ? null : description,
        })),
        // The API treats correct IDs as a set. Question and option array order still matters.
        correct_options: [...correct_options].sort((a, b) => a - b),
    }))
}

export function sameQuestions(left, right) {
    return JSON.stringify(questionPayload(left)) === JSON.stringify(questionPayload(right))
}

export function validateQuestions(questions) {
    if (questions.length > MAX_QUESTIONS) return { message: `Use at most ${MAX_QUESTIONS} questions.` }
    const ids = new Set()
    for (const { id, title, input_type, options, correct_options } of questions) {
        const error = (field, message, optionId) => ({ questionId: id, optionId, field, message })
        if (!isEntryId(id) || ids.has(id)) return error("question", "Question IDs must be unique positive integers.")
        ids.add(id)
        if (isBlank(title) || length(title) > 300) return error("title", "Enter a question title from 1 to 300 characters.")
        if (!Object.hasOwn(QUESTION_TYPES, input_type)) return error("type", "Select a question type.")
        if (options.length < 2 || options.length > MAX_OPTIONS) return error("options", "Add between 2 and 10 options.")
        if (input_type === "true_false" && options.length !== 2) return error("options", "True / false requires exactly two options.")

        const optionIds = new Set()
        for (const option of options) {
            if (!isEntryId(option.id) || optionIds.has(option.id)) return error("options", "Option IDs must be unique within the question.")
            optionIds.add(option.id)
            if (isBlank(option.answer) || length(option.answer) > 150) {
                return error("answer", "Enter answer text from 1 to 150 characters.", option.id)
            }
            if (option.description != null && !isBlank(option.description) && length(option.description) > 600) {
                return error("description", "Use at most 600 characters for the description.", option.id)
            }
        }
        if (!correct_options.length || (input_type !== "multiple_choice" && correct_options.length !== 1)) {
            return error("correct", input_type === "multiple_choice" ? "Select at least one correct answer." : "Select one correct answer.")
        }
        if (new Set(correct_options).size !== correct_options.length || correct_options.some(id => !optionIds.has(id))) {
            return error("correct", "Select unique correct answers from this question's options.")
        }
    }
    return null
}

// Keep allocated IDs reserved for this editor, even after removing a row.
export function createQuestionIds() {
    const questionIds = new Set()
    const optionIds = new Map()
    function reserve(questions) {
        for (const question of questions) {
            questionIds.add(question.id)
            const used = optionIds.get(question.id) ?? new Set()
            for (const option of question.options) used.add(option.id)
            optionIds.set(question.id, used)
        }
    }
    function allocate(used) {
        let next = 1
        for (const id of used) next = Math.max(next, id + 1)
        if (next > MAX_ENTRY_ID) {
            next = 1
            while (used.has(next)) next++
        }
        used.add(next)
        return next
    }
    return {
        reserve,
        question() {
            const id = allocate(questionIds)
            optionIds.set(id, new Set())
            return id
        },
        option(questionId) {
            return { id: allocate(optionIds.get(questionId)), answer: "", description: null }
        },
    }
}

export function moveFormEntry(items, id, index) {
    const from = items.findIndex(item => item.id === id)
    if (from < 0 || from === index || index < 0 || index >= items.length) return items
    const reordered = [...items]
    reordered.splice(index, 0, ...reordered.splice(from, 1))
    return reordered
}

export function reorderTarget(scope, index, move, disabled) {
    // A drag started in another list (or another question's options) cannot drop here.
    const format = `application/x-studydesk-${scope}`
    return {
        onDragOver(event) {
            if (disabled || !event.dataTransfer.types.includes(format)) return
            event.preventDefault()
            event.dataTransfer.dropEffect = "move"
        },
        onDrop(event) {
            if (disabled || !event.dataTransfer.types.includes(format)) return
            event.preventDefault()
            move(Number(event.dataTransfer.getData(format)), index)
        },
    }
}

export function changeQuestionType(question, type) {
    if (type === "true_false" && question.options.length !== 2) return question
    const correct_options = type === "multiple_choice" || question.correct_options.length === 1
        ? question.correct_options : []
    return { ...question, input_type: type, correct_options }
}
