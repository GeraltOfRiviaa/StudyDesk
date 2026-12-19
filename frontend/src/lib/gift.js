import { MAX_QUESTIONS, validateQuestions } from "./questionBuilder.js"

const escapePattern = /[\\:#=~{}\n]/g
const escaped = /\\([\\:#=~{}n])/g
const formatPattern = /^\[(plain|html|moodle|markdown)\]/
const richText = /<\/?[a-z][^>]*>|<!--|&(?:#\w+|[a-z]+);|@@PLUGINFILE@@/i
const trueFalseAnswers = ["True", "False"]
const weightTolerance = 0.001 // Moodle rounds stored fractions before writing percentages.
const trueLabels = new Set(["true", "pravda"])
const falseLabels = new Set(["false", "nepravda"])

const closeWeight = (weight, expected) => Math.abs(weight - expected) < weightTolerance
const escapeText = text => text.replace(escapePattern, char => char === "\n" ? "\\n" : `\\${char}`)
const unescapeText = text => text.replace(escaped, (_, char) => char === "n" ? "\n" : char)

function controls(text) {
    // Consume escapes before looking for syntax so escaped markers stay inside the text.
    return [...text.matchAll(/\\[\\:#=~{}n]|####|::|[{}~=#]/g)].filter(match => match[0][0] !== "\\")
}

function trueFalseOrder(labels) {
    const trueIndex = labels.findIndex(label => trueLabels.has(label.toLowerCase()))
    const falseIndex = labels.findIndex(label => falseLabels.has(label.toLowerCase()))
    return trueIndex >= 0 && falseIndex >= 0 ? trueIndex : -1
}

function parseBlock(text, firstLine, id, trueFalseLabels) {
    const omitted = new Set()
    const lineAt = index => firstLine + text.slice(0, index).split("\n").length - 1
    let title
    let start = 0
    const skip = (reason, index = start, message) => ({ skipped: { line: lineAt(index), reason, title, message } })
    const tokens = controls(text)
    if (text.startsWith("::")) {
        const end = tokens.find(token => token[0] === "::" && token.index > 0)
        if (!end) return skip("titleSyntax")
        start = end.index + 2
        omitted.add("questionName")
    }

    const braces = tokens.filter(token => token.index >= start && ["{", "}"].includes(token[0]))
    const [open, close, extra] = braces
    if (!open) return skip("description")
    if (open[0] !== "{" || !close || close[0] !== "}" || extra) {
        return skip("braces", (extra ?? close ?? open).index)
    }
    if (text.slice(close.index + 1).trim()) return skip("missingWord", close.index)

    let unsupportedFormatting = false
    function readText(raw, inheritedFormat = "moodle") {
        raw = raw.trim()
        const tag = raw.match(formatPattern)
        const format = tag?.[1] ?? inheritedFormat
        if (tag && format !== "plain") omitted.add("format")
        const value = unescapeText(raw.slice(tag?.[0].length ?? 0))
        if (format === "markdown" || (format !== "plain" && richText.test(value))) unsupportedFormatting = true
        return { value, format }
    }

    const prompt = readText(text.slice(start, open.index))
    title = prompt.value
    const answerStart = open.index + 1
    let answerEnd = close.index
    const inside = tokens.filter(token => token.index >= answerStart && token.index < answerEnd)
    const general = inside.findLast(token => token[0] === "####")
    if (general) {
        answerEnd = general.index
        omitted.add("generalFeedback")
    }
    const answers = text.slice(answerStart, answerEnd).trim()
    if (!answers) return skip("essay", open.index)
    if (answers.startsWith("#")) return skip("numerical", open.index)

    const answerTokens = inside.filter(token => token.index < answerEnd)
    const markers = answerTokens.filter(token => token[0] === "~" || token[0] === "=")
    const firstFeedback = answerTokens.find(token => token[0] === "#")
    const tf = text.slice(answerStart, firstFeedback?.index ?? answerEnd).trim()
    let input_type, options, correct_options
    if (["T", "TRUE", "F", "FALSE"].includes(tf) && !markers.length) {
        if (firstFeedback) omitted.add("answerFeedback")
        input_type = "true_false"
        options = trueFalseLabels.map((answer, index) => ({ id: index + 1, answer, description: null }))
        const trueIndex = trueFalseOrder(trueFalseLabels)
        correct_options = [tf.startsWith("T") ? trueIndex + 1 : 2 - trueIndex]
    } else {
        if (!markers.some(token => token[0] === "~")) {
            return skip(markers.length && answers.includes("->") ? "matching" : "shortAnswer", open.index)
        }
        if (text.slice(answerStart, markers[0].index).trim() || markers.length < 2) {
            return skip("answerSyntax", markers[0].index)
        }
        options = []
        correct_options = []
        const weights = []
        let explicitCorrect = 0
        for (const [index, marker] of markers.entries()) {
            const boundary = markers[index + 1]?.index ?? answerEnd
            const entry = text.slice(marker.index + 1, boundary)
            const feedback = controls(entry).find(token => token[0] === "#")
            if (feedback) omitted.add("answerFeedback")
            const raw = entry.slice(0, feedback?.index).trim()
            const weightTag = raw.match(/^%(-?\d+(?:\.\d+)?)%/)
            if (/^%(?:[-+]?\d|[^%\s]*%)/.test(raw) && !weightTag) return skip("weightSyntax", marker.index)
            const isEqual = marker[0] === "="
            if (isEqual) explicitCorrect++
            const weight = weightTag ? Number(weightTag[1]) : isEqual ? 100 : 0
            if (!Number.isFinite(weight) || Math.abs(weight) > 100 || (isEqual && weightTag)) {
                return skip("customWeights", marker.index)
            }
            const answer = readText(raw.slice(weightTag?.[0].length ?? 0), prompt.format).value
            if (!answer.trim()) return skip("answerSyntax", marker.index)
            options.push({ id: index + 1, answer, description: null })
            weights.push(weight)
            if (weight > 0) correct_options.push(index + 1)
        }

        // Moodle uses '=' for single choice. Checkbox answers use only '~' and percentages.
        const count = correct_options.length
        if (explicitCorrect === 1 && count === 1 && weights.every(weight => weight === 0 || weight === 100)) {
            input_type = "single_choice"
        } else if (!explicitCorrect && count >= 2 && weights.every(weight =>
            weight === 0 || closeWeight(Math.abs(weight), 100 / count))) {
            input_type = "multiple_choice"
        } else {
            return skip("customWeights", open.index)
        }
    }

    if (unsupportedFormatting) return skip("richText")
    const question = { id, title, input_type, options, correct_options }
    const error = validateQuestions([question])
    if (error) return skip("validation", open.index, error.message)
    return { question, omitted: [...omitted] }
}

export function parseGift(source) {
    const questions = []
    const skipped = []
    const omissions = []
    let block = []
    let firstLine
    let hasMetadata = false
    let trueFalseLabels = trueFalseAnswers

    function finish() {
        if (!block.length) return
        const text = block.join("\n").trimEnd()
        block = []
        const result = parseBlock(text, firstLine, questions.length + 1, trueFalseLabels)
        if (result.skipped) {
            skipped.push({ ...result.skipped, title: result.skipped.title || text.split("\n")[0].slice(0, 150) })
        } else if (questions.length === MAX_QUESTIONS) {
            skipped.push({ line: firstLine, title: result.question.title, reason: "questionLimit" })
        } else {
            questions.push(result.question)
            const fields = hasMetadata ? [...result.omitted, "metadata"] : result.omitted
            if (fields.length) omissions.push({ line: firstLine, fields })
        }
    }

    const lines = source.replace(/^\uFEFF/, "").split(/\r\n|\n|\r/)
    for (const [index, raw] of lines.entries()) {
        const line = index + 1
        const trimmed = raw.trim()
        if (!trimmed) {
            finish()
            hasMetadata = false
            trueFalseLabels = trueFalseAnswers
        } else if (trimmed.startsWith("//")) {
            if (/\[(?:id|tag):/.test(trimmed)) hasMetadata = true
            const labelComment = trimmed.match(/^\/\/ StudyDesk true\/false: ([\p{L}]+) \| ([\p{L}]+)$/u)
            if (!block.length && labelComment && trueFalseOrder(labelComment.slice(1)) >= 0) {
                trueFalseLabels = labelComment.slice(1)
            }
            // Keep physical line indices even when a comment is inside a question.
            if (block.length) block.push("")
        } else if (trimmed.startsWith("$CATEGORY:")) {
            finish()
            omissions.push({ line, fields: ["category"] })
            hasMetadata = false
            trueFalseLabels = trueFalseAnswers
        } else {
            if (!block.length) firstLine = line
            block.push(block.length ? raw : raw.trimStart())
        }
    }
    finish()
    return { questions, skipped, omissions }
}

export function readGiftFile(file) {
    return file.arrayBuffer().then(buffer => new TextDecoder("utf-8", { fatal: true }).decode(buffer))
}

export function exportGift(questions) {
    const blocks = []
    const skipped = []
    const omissions = []
    for (const [index, question] of questions.entries()) {
        const { title, input_type, options, correct_options } = question
        const position = index + 1
        const labels = options.map(option => option.answer)
        const trueIndex = input_type === "true_false" ? trueFalseOrder(labels) : -1
        let reason
        if (validateQuestions([question])) reason = "unsupportedExport"
        else if (input_type === "multiple_choice" && correct_options.length < 2) reason = "customWeights"
        else if (input_type === "true_false" && trueIndex < 0) {
            reason = "trueFalseLabels"
        } else if ([title, ...options.map(option => option.answer)].some(text =>
            /^[\t\n\v\f\r ]|[\t\n\v\f\r ]$|\r/.test(text) || text.includes("\0"))) reason = "textBoundaries"
        if (reason) {
            skipped.push({ position, title, reason })
            continue
        }
        if (options.some(option => option.description)) omissions.push({ position, fields: ["optionDescriptions"] })

        const correct = new Set(correct_options)
        // A plain format marker protects literal markup, leading percent weights and comment-like prompts.
        const prompt = `[plain]${escapeText(title)}`
        if (input_type === "true_false") {
            // Moodle ignores comments and uses its native labels. StudyDesk can restore the authored labels and order.
            const comment = labels.some((label, i) => label !== trueFalseAnswers[i])
                ? `// StudyDesk true/false: ${labels.join(" | ")}\n` : ""
            if (comment) omissions.push({ position, fields: ["moodleTrueFalseLabels"] })
            blocks.push(`${comment}${prompt}{${options[trueIndex].id === correct_options[0] ? "TRUE" : "FALSE"}}`)
            continue
        }
        const weight = Number((100 / correct.size).toFixed(5))
        const entries = options.map(option => {
            const marker = !correct.has(option.id) ? "~" : input_type === "single_choice" ? "=" : `~%${weight}%`
            return `${marker}[plain]${escapeText(option.answer)}`
        })
        blocks.push(`${prompt} {\n${entries.join("\n")}\n}`)
    }
    return { text: blocks.length ? `${blocks.join("\n\n")}\n` : "", skipped, omissions }
}

export function giftFilename(title) {
    const safeTitle = title.replace(/[<>:"/\\|?*\p{Cc}]/gu, "_").trim().replace(/\.+$/, "")
    const base = safeTitle || "quiz"
    return `${/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(base) ? "_" : ""}${base}.gift`
}
