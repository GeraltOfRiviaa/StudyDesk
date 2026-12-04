import assert from "node:assert/strict"
import { test } from "node:test"
import { backDestination, withBackLocation } from "../src/lib/backNavigation.js"

test("back restores the app origin, filters, fragment and the prior entry's own origin", () => {
    const library = { pathname: "/library", search: "?q=Exam&tags=sample", hash: "#table", state: { selection: "form" } }
    const history = { pathname: "/forms/abc/results", search: "", hash: "", state: withBackLocation(library, { title: "Exam" }) }
    const attempt = { pathname: "/forms/abc/results/def", state: withBackLocation(history) }
    assert.deepEqual(backDestination(attempt, "/library"), {
        to: { pathname: history.pathname, search: "", hash: "" }, state: history.state,
    })
    assert.deepEqual(backDestination(history, "/library"), {
        to: { pathname: "/library", search: library.search, hash: library.hash }, state: library.state,
    })
})

test("back uses its configured fallback for direct visits, unsafe origins or self-links", () => {
    const current = { pathname: "/forms/abc/results/def", search: "", hash: "" }
    const fallback = "/forms/abc/results"
    const expected = { to: { pathname: fallback, search: "", hash: "" } }
    assert.deepEqual(backDestination(current, fallback), expected)
    for (const pathname of ["//example.com", "/\\example.com", "/\t/example.com", "https://example.com", "javascript:alert(1)", current.pathname]) {
        assert.deepEqual(backDestination({ ...current, state: { backLocation: { pathname } } }, fallback), expected)
    }
    assert.deepEqual(backDestination(current, "//example.com"), { to: "/library" })
})
