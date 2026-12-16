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
