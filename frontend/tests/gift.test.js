import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { test } from "node:test"
import { exportGift, giftFilename, parseGift, readGiftFile } from "../src/lib/gift.js"

const question = (id, input_type, title, labels, correct_options) => ({
    id, input_type, title, correct_options,
    options: labels.map((answer, index) => ({ id: index + 1, answer, description: null })),
})

const questions = [
    question(1, "single_choice", "// Příliš žluťoučký kůň {x} # ~ = : \\n\nDruhý řádek", ["Chybně", "[html]<text>", "%50% správně"], [3]),
    question(2, "multiple_choice", "Zvolte {tři}.", ["A ~ B", "Ne", "C # D", "E = F"], [1, 3, 4]),
    question(3, "true_false", "Dva je liché číslo.", ["Nepravda", "Pravda"], [1]),
    question(4, "true_false", "A is a letter.", ["True", "False"], [1]),
]

test("all supported question types round-trip in UTF-8 with prompts, option order and keys intact", async () => {
    const result = exportGift(questions)
    assert.deepEqual(result.skipped, [])
    assert.deepEqual(result.omissions, [{ position: 3, fields: ["moodleTrueFalseLabels"] }])
    assert.equal(result.text.match(/~%33\.33333%/g).length, 3)
    assert.match(result.text, /\{FALSE\}/)
    assert.match(result.text, /\{TRUE\}/)
    assert.match(result.text, /\\\{x\\\} \\# \\~ \\= \\:/)
    const source = await readGiftFile(new Blob([result.text]))
    assert.deepEqual(parseGift(source), { questions, skipped: [], omissions: [] })
})

test("imports the GIFT file exported by a live Moodle 5.3.1 question bank", async () => {
    const bytes = await readFile(new URL("./fixtures/moodle-5.3.1-export.gift", import.meta.url))
    const source = new TextDecoder("utf-8", { fatal: true }).decode(bytes)
    const result = parseGift(source)
    assert.deepEqual(result.skipped, [])
    assert.deepEqual(result.questions, [
        question(1, "single_choice", "StudyDesk test: Co znamená dům? {a} # = ~", ["tree", "house", "road"], [2]),
        question(2, "multiple_choice", "StudyDesk test: Vyberte červené plody.", ["jahoda", "mrkev", "malina"], [1, 3]),
        question(3, "true_false", "StudyDesk test: Dva je liché číslo.", ["True", "False"], [2]),
    ])
    assert.deepEqual(result.omissions.map(({ fields }) => fields), [
        ["category"], ["questionName"], ["questionName"], ["questionName"],
    ])
})

test("reads Moodle export syntax, IDs and tags, per-answer feedback, general feedback and category directives", () => {
    // Synthetic example following Moodle's writequestion() and write_idnumber_and_tags() output.
    const source = `\uFEFF// question: 0  name: Category
$CATEGORY: $course$/StudyDesk

// question: 8  name: Czech words
// [id:quiz-8] [tag:Czech]
::Czech words::[plain]Které slovo je česky?{
    ~Haus#Deutsch
    =dům
    ####Všeobecná zpětná vazba
}

// question: 9  name: Accents
::Accents::Vyberte slova s háčkem.{
    ~%50%kůň
    ~%-50%ano
    ~%50%řeč
}

// question: 10  name: TrueFalse
::TrueFalse::Voda je suchá.{F#Špatně#Správně}
`
    const result = parseGift(source.replaceAll("\n", "\r\n"))
    assert.deepEqual(result.questions, [
        question(1, "single_choice", "Které slovo je česky?", ["Haus", "dům"], [2]),
        question(2, "multiple_choice", "Vyberte slova s háčkem.", ["kůň", "ano", "řeč"], [1, 3]),
        question(3, "true_false", "Voda je suchá.", ["True", "False"], [2]),
    ])
    assert.deepEqual(result.skipped, [])
    assert.deepEqual(result.omissions, [
        { line: 2, fields: ["category"] },
        { line: 6, fields: ["questionName", "generalFeedback", "answerFeedback", "metadata"] },
        { line: 13, fields: ["questionName"] },
        { line: 20, fields: ["questionName", "answerFeedback"] },
    ])
})

test("malformed and unsupported blocks are skipped individually with source lines", () => {
    const result = parseGift([
        "// heading\nBroken {\n~A\n// retained offset\n~%bad", "::Broken {T}", "Missing open }", "Empty {=ok~}",
        "Wrong weight {~%50wrong ~%50%right}", "Essay {}", "Numeric {#12:1}", "Short {=x =y}",
        "Match {=A -> B =C -> D}", "A {=B ~C} gap.", "[html]<p>Rich question</p>{T}",
        "Different {~%60%yes ~%40%also ~no}", "Valid {T}",
    ].join("\n\n"))
    assert.deepEqual(result.questions, [question(1, "true_false", "Valid", ["True", "False"], [1])])
    assert.deepEqual(result.skipped.map(({ line, reason }) => [line, reason]), [
        [2, "braces"], [7, "titleSyntax"], [9, "braces"], [11, "answerSyntax"], [13, "weightSyntax"],
        [15, "essay"], [17, "numerical"], [19, "shortAnswer"], [21, "matching"], [23, "missingWord"],
        [25, "richText"], [27, "customWeights"],
    ])
    assert.equal(parseGift("// comment\n\n$CATEGORY: x").questions.length, 0)
    assert.deepEqual(parseGift("Prompt {~%40%bad ~%40%also ~no}").skipped.map(issue => issue.reason), ["customWeights"])
    assert.deepEqual(parseGift("Prompt {~%50%ok ~%50%also ~%-100%bad}").skipped.map(issue => issue.reason), ["customWeights"])
    assert.deepEqual(parseGift("Prompt {=yes ~% growth}").questions[0].options.map(option => option.answer), ["yes", "% growth"])
})

test("reports malformed syntax on the physical line after comments and keeps later valid questions", () => {
    const result = parseGift("Q {\n~valid\n// comment\n~%70bad\n}\n\nYes {TRUE}")
    assert.deepEqual(result.skipped.map(({ line, reason }) => [line, reason]), [[4, "weightSyntax"]])
    assert.equal(result.questions[0].title, "Yes")
})

test("reports StudyDesk limits, omitted answer descriptions and unrepresentable saved questions", () => {
    const source = Array.from({ length: 501 }, (_, i) => `Test ${i} {T}`).join("\n\n")
    const parsed = parseGift(source)
    assert.equal(parsed.questions.length, 500)
    assert.deepEqual(parsed.skipped, [{ line: 1001, title: "Test 500", reason: "questionLimit" }])
    const [single, multi, tf] = structuredClone(questions)
    single.options[0].description = "Private answer note"
    multi.correct_options = [1]
    tf.options[0].answer = "Unclear"
    const result = exportGift([single, multi, tf, { ...single, title: " Trailing spaces " }])
    assert.deepEqual(result.omissions, [{ position: 1, fields: ["optionDescriptions"] }])
    assert.deepEqual(result.skipped.map(({ reason }) => reason), ["customWeights", "trueFalseLabels", "textBoundaries"])
    assert.doesNotMatch(result.text, /Private answer note/)
    assert.equal(exportGift([]).text, "")
    assert.equal(giftFilename("Český: kvíz"), "Český_ kvíz.gift")
    assert.equal(giftFilename("CON"), "_CON.gift")
})

test("rejects invalid UTF-8 rather than replacing accents", async () => {
    await assert.rejects(readGiftFile(new Blob([new Uint8Array([0xff, 0xfe, 0x54, 0x00])])), TypeError)
})
