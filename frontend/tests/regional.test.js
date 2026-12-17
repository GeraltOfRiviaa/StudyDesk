import assert from "node:assert/strict"
import { test } from "node:test"
import { dateDraft, formatDate, formatDateDraft, formatPercentage, parseEditableDate } from "../src/i18n/regional.js"
import { resolveEventStart } from "../src/lib/eventFields.js"

test("editable dates use the active locale and validate real calendar days", () => {
    assert.equal(parseEditableDate("02/29/2024", "en"), "2024-02-29")
    assert.equal(parseEditableDate("29.02.2024", "cs"), "2024-02-29")
    assert.equal(parseEditableDate("02/29/2023", "en"), null)
    assert.equal(parseEditableDate("31.04.2024", "cs"), null)
    assert.equal(parseEditableDate("04.03.2024", "en"), null)
    assert.equal(parseEditableDate("01/01/0000", "en"), null)
    assert.equal(parseEditableDate("31.12.9999", "cs"), "9999-12-31")
})

test("switching formats preserves canonical dates and the exact text of unfinished input", () => {
    const date = dateDraft("03/04/2024", "en")
    assert.equal(formatDateDraft(date, "cs"), "04.03.2024")
    const draft = dateDraft("03/04/20", "en")
    assert.equal(formatDateDraft(draft, "cs"), "03/04/20")
    const invalid = dateDraft("31.02.2024", "cs")
    assert.equal(formatDateDraft(invalid, "en"), "31.02.2024")
    assert.throws(() => resolveEventStart({ date: invalid, time: "15:30", timezone: "Europe/Prague" }))
})

test("the localized date still maps to the correct UTC instant across DST", () => {
    const date = dateDraft("31.03.2024", "cs")
    const at = resolveEventStart({ date, time: "03:30", timezone: "Europe/Prague" })
    assert.equal(at.toString(), "2024-03-31T01:30:00Z")
    assert.equal(formatDate(at.epochMilliseconds, { timeStyle: "short", timeZone: "Europe/Prague" }, "en"), "03:30")
    assert.throws(() => resolveEventStart({ date, time: "02:30", timezone: "Europe/Prague" }))
    assert.match(formatPercentage(12.5, 2, "cs"), /^12,5\s*%$/)
})
