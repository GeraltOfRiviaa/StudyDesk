import assert from "node:assert/strict"
import { readdir, readFile } from "node:fs/promises"
import { test } from "node:test"
import i18n from "../src/i18n/index.js"
import { applyLanguage, detectLanguage, languageStorageKey, readLanguage } from "../src/i18n/language.js"

function keys(messages, prefix = "") {
    return Object.entries(messages).flatMap(([key, value]) => {
        const path = prefix + key
        if (typeof value === "object" && value !== null) return keys(value, path + ".")
        assert.equal(typeof value, "string", path)
        assert.ok(value.trim(), path)
        return path
    }).sort()
}

test("English and Czech provide the same feature files and translation keys", async () => {
    const en = new URL("../src/i18n/en/", import.meta.url)
    const cs = new URL("../src/i18n/cs/", import.meta.url)
    const files = (await readdir(en)).sort()
    assert.deepEqual((await readdir(cs)).sort(), files)
    for (const file of files) {
        const [english, czech] = await Promise.all([en, cs].map(async locale => (
            JSON.parse(await readFile(new URL(file, locale), "utf8"))
        )))
        assert.deepEqual(keys(czech), keys(english), file)
    }
})

test("literal translation references resolve in both catalogs", async () => {
    const source = new URL("../src/", import.meta.url)
    const entries = await readdir(source, { recursive: true })
    const files = entries.filter(entry => /\.(js|jsx)$/.test(entry))
    for (const file of files) {
        const code = await readFile(new URL(file.replaceAll("\\", "/"), source), "utf8")
        for (const [, key] of code.matchAll(/\bt\(["']([a-z]+:[\w.]+)["']/g)) {
            for (const lng of ["en", "cs"]) {
                assert.ok(i18n.exists(key, { lng, fallbackLng: false, count: 2 }), `${file}: ${lng} ${key}`)
            }
        }
    }
})

test("Czech item and tag counts use the correct grammatical forms", () => {
    const t = i18n.getFixedT("cs")
    assert.equal(t("library:confirmDeleteItems", { count: 1 }), "Trvale smazat 1 vybranou položku?")
    assert.equal(t("library:confirmDeleteItems", { count: 3 }), "Trvale smazat 3 vybrané položky?")
    assert.equal(t("library:confirmDeleteTags", { count: 8 }), "Trvale smazat 8 vybraných štítků?")
})

test("GIFT diagnostics and preview counts are localized", () => {
    const reasons = ["titleSyntax", "description", "braces", "missingWord", "essay", "numerical", "matching",
        "shortAnswer", "answerSyntax", "weightSyntax", "customWeights", "richText", "validation", "questionLimit",
        "unsupportedExport", "trueFalseLabels", "textBoundaries"]
    const fields = ["questionName", "format", "answerFeedback", "generalFeedback", "category", "metadata",
        "optionDescriptions", "moodleTrueFalseLabels"]
    for (const lng of ["en", "cs"]) {
        for (const reason of reasons) assert.ok(i18n.exists(`forms:gift.reason.${reason}`, { lng, fallbackLng: false }))
        for (const field of fields) assert.ok(i18n.exists(`forms:gift.field.${field}`, { lng, fallbackLng: false }))
    }
    const t = i18n.getFixedT("cs")
    assert.equal(t("forms:gift.skipped", { count: 1 }), "Vynechá se 1 otázka")
    assert.equal(t("forms:gift.skipped", { count: 3 }), "Vynechají se 3 otázky")
    assert.equal(t("forms:gift.skipped", { count: 5 }), "Vynechá se 5 otázek")
})

test("MDXEditor keys resolve in both languages and interpolate toolbar parameters", () => {
    const english = i18n.getFixedT("en", "library")
    const czech = i18n.getFixedT("cs", "library")
    assert.equal(english("markdownEditor.toolbar.blockTypes.heading", { level: 2 }), "Heading 2")
    assert.equal(czech("markdownEditor.toolbar.blockTypes.heading", { level: 2 }), "Nadpis 2")
    assert.equal(czech("markdownEditor.toolbar.source"), "Zdrojový režim")
    assert.equal(czech("markdownEditor.createLink.urlPlaceholder"), "Vložte adresu URL")
})

test("Onboarding checklist IDs and tour message parameters resolve in both languages", () => {
    const ids = ["note_table", "note", "file_catalog", "calendar", "quiz"]
    for (const lng of ["en", "cs"]) {
        const t = i18n.getFixedT(lng, "onboarding")
        for (const id of ids) {
            assert.ok(i18n.exists(`onboarding:walkthroughs.${id}.title`, { lng, fallbackLng: false }))
            assert.ok(i18n.exists(`onboarding:walkthroughs.${id}.description`, { lng, fallbackLng: false }))
        }
        assert.match(t("steps.fileRelations", { noteTitle: "Optics" }), /Optics/)
        assert.match(t("steps.assignForm", { formTitle: "Study quiz" }), /Study quiz/)
        // Driver.js supplies the counts when it renders the checklist.
        const progress = t("progress", { done: "{{done}}", total: "{{total}}" })
        assert.match(progress, /\{\{done\}\}/)
        assert.match(progress, /\{\{total\}\}/)
    }
})

test("first visit detects the browser locale and an explicit choice takes priority", () => {
    assert.equal(detectLanguage(undefined, "cs-CZ"), "cs")
    assert.equal(detectLanguage(undefined, "en-GB"), "en")
    assert.equal(detectLanguage(undefined, "fr-FR"), "en")
    assert.equal(detectLanguage("en", "cs-CZ"), "en")
    assert.equal(detectLanguage("invalid", "cs-CZ"), "cs")
})

test("language selection updates the document and persists when storage is available", () => {
    const preferences = new Map()
    const browser = {
        document: { documentElement: { lang: "en" } },
        navigator: { language: "en-US" },
        localStorage: {
            getItem: key => preferences.get(key),
            setItem: (key, value) => preferences.set(key, value),
        },
    }
    applyLanguage(browser, "cs")
    assert.equal(browser.document.documentElement.lang, "cs")
    assert.equal(preferences.get(languageStorageKey), "cs")
    assert.equal(readLanguage(browser), "cs")
    Object.defineProperty(browser, "localStorage", { get() { throw new Error("unavailable") } })
    assert.equal(readLanguage(browser), "en")
    applyLanguage(browser, "cs")
    assert.equal(browser.document.documentElement.lang, "cs")
})

test("bundled resources change immediately and missing translations fall back to English", async () => {
    i18n.addResource("en", "shared", "testFallback", "English fallback")
    try {
        const change = i18n.changeLanguage("cs")
        assert.equal(i18n.t("language"), "Jazyk")
        assert.equal(i18n.t("testFallback"), "English fallback")
        await change
    } finally {
        await i18n.changeLanguage("en")
    }
})
