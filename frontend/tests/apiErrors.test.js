import assert from "node:assert/strict"
import { test } from "node:test"
import { apiErrorMessage, readApiError } from "../src/api/errors.js"
import i18n from "../src/i18n/index.js"

test("localizes all validation issues and preserves the HTTP response for recovery", async () => {
    const response = Response.json({ detail: [
        { type: "string_too_long", loc: ["body", "title"], ctx: { max_length: 5 }, msg: "English diagnostic" },
        { type: "password_bytes", loc: ["body", "password"], ctx: { limit: 72 }, msg: "Internal value" },
    ] }, { status: 422 })
    const t = i18n.getFixedT("cs")
    assert.equal(await apiErrorMessage(response, { t }), "Název — Zadejte nejvýše 5 znaků.\nHeslo — Použijte heslo do 72 bajtů v kódování UTF-8.")
    assert.equal(response.status, 422)
    assert.deepEqual((await response.json()).detail, (await readApiError(response)).detail)
})

test("uses localized fallbacks for network, unexpected and unknown errors", async () => {
    const t = i18n.getFixedT("cs")
    assert.equal(await apiErrorMessage(new TypeError("fetch failed"), { t }), t("errors:network"))
    assert.equal(await apiErrorMessage(new Error("internal reason"), { t }), t("errors:unexpected"))
    assert.equal(await apiErrorMessage(Response.json({ code: "new_code", detail: "internal reason" }), { t }), t("errors:unexpected"))
    assert.equal(await apiErrorMessage(new DOMException("cancelled", "AbortError"), { t }), null)
})

test("translates manual error codes and falls back to safe identity conflict codes for older responses", async () => {
    const t = i18n.getFixedT("cs")
    assert.equal(await apiErrorMessage(Response.json({ code: "cursor_invalid", detail: "Invalid cursor" }), { t }), t("errors:api.cursor_invalid"))
    assert.equal(await apiErrorMessage(Response.json({ detail: "Email already in use" }), { t }), t("errors:api.email_conflict"))
})
