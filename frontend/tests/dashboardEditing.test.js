import assert from "node:assert/strict"
import { test } from "node:test"
import { planDashboardGesture, validateDashboardSnapshot } from "../src/lib/dashboardLayout.js"
import {
    changeDraft, dashboardDraft, draftConflicts, draftItems, layoutBatch, rebaseDashboardDraft,
} from "../src/lib/dashboardDraft.js"
import {
    changeFilterMatch, changeFilterTags, containerSettings, containerViews, settingsConflict, settingsMatch, settingsPatch,
    withoutUnavailableTags,
} from "../src/lib/dashboardSettings.js"

const rect = (x, y, w = 1, h = 1) => ({ x, y, w, h })
const single = (id, desktop, tablet = desktop, mobile = tablet) => ({
    id, title: id, type: "note", view: "single", layout: { desktop, tablet, mobile },
})

test("reconciling confirmed missing tags preserves other draft fields and explicit untagged filtering", () => {
    const baseline = containerSettings({ view: "table", title: "Notes", filter_tags: ["one"], filter_match: "all" })
    const desired = { ...baseline, filter_tags: ["one", "two"], filter_query: "Latest input", sort: "tags" }
    const oneMissing = withoutUnavailableTags(desired, new Set(["one"]))
    assert.deepEqual(oneMissing, { ...desired, filter_tags: ["two"] })
    const gone = new Set(["one", "two"])
    const updatedBase = withoutUnavailableTags(baseline, gone)
    const updatedDraft = withoutUnavailableTags(desired, gone)
    assert.deepEqual(updatedDraft, { ...desired, filter_tags: [], filter_match: null })
    assert.deepEqual(settingsPatch("table", updatedBase, updatedDraft), { filter_query: "Latest input", sort: "tags" })
    const untagged = { ...updatedDraft, filter_match: "none" }
    assert.equal(withoutUnavailableTags(untagged, gone), untagged)
})
const table = (id, desktop) => ({ ...single(id, desktop), view: "table" })
const versions = { desktop: "a".repeat(64), tablet: "b".repeat(64), mobile: "c".repeat(64) }
const snapshot = items => ({ items, layout_versions: versions })

test("direct swaps exchange anchors and preserve each tile's dimensions and the other breakpoints", () => {
    const a = single("a", rect(0, 0), rect(0, 2), rect(0, 5))
    const b = single("b", rect(3, 0, 2), rect(2, 0, 2), rect(0, 8, 2))
    const untouched = single("still", rect(7, 3), rect(3, 3), rect(1, 3))
    const saved = validateDashboardSnapshot(snapshot([a, b, untouched]))
    const swap = planDashboardGesture(saved.items, "desktop", "a", rect(3, 0), true)
    assert.deepEqual(swap, { a: rect(3, 0), b: rect(0, 0, 2) })
    const edited = changeDraft(dashboardDraft(saved), "desktop", swap)
    assert.deepEqual(draftItems(edited).map(item => item.layout.mobile), saved.items.map(item => item.layout.mobile))
    assert.deepEqual(draftItems(edited)[2], untouched)
    assert.deepEqual(layoutBatch(edited), {
        expected_versions: { desktop: versions.desktop },
        items: [{ id: "a", layout: { desktop: swap.a } }, { id: "b", layout: { desktop: swap.b } }],
    })
    const reverted = changeDraft(edited, "desktop", { a: a.layout.desktop, b: b.layout.desktop })
    assert.deepEqual(layoutBatch(reverted).items, [])
})

test("invalid swap endpoints, stationary blockers, multiple targets and resizing reject a swap", () => {
    const cases = [
        [[single("a", rect(6, 0)), table("b", rect(0, 0, 3, 2))], rect(0, 0), true],
        [[single("a", rect(0, 0)), table("b", rect(1, 0, 3, 2))], rect(1, 0), true],
        [[single("a", rect(0, 0)), table("b", rect(4, 0, 3, 2)), single("still", rect(2, 0))], rect(4, 0), true],
        [[single("a", rect(0, 5, 2)), single("b", rect(0, 0)), single("still", rect(1, 0))], rect(0, 0, 2), true],
        [[single("a", rect(0, 0)), single("b", rect(1, 0))], rect(0, 0, 2), false],
        [[single("a", rect(0, 2999))], rect(0, 2999, 1, 2), false],
    ]
    for (const [items, target, allowSwap] of cases) assert.equal(planDashboardGesture(items, "desktop", "a", target, allowSwap), null)
})

test("rebase restores both intended destinations after a reported temporary swap movement", () => {
    const original = snapshot([single("a", rect(0, 0)), single("b", rect(1, 0)), single("c", rect(0, 9))])
    let draft = changeDraft(dashboardDraft(original), "desktop", { a: rect(1, 0), b: rect(0, 0) })
    draft = changeDraft(draft, "mobile", { c: rect(1, 9) })
    const latest = structuredClone(original)
    latest.items[0].layout.desktop = rect(0, 2)
    latest.layout_versions.desktop = "d".repeat(64)
    const temporary = { id: "a", breakpoint: "desktop", rectangle: rect(0, 2), phase: "temporary" }

    const recovered = rebaseDashboardDraft(draft, latest, { confirmed: [temporary] })
    assert.equal(draftConflicts(recovered).length, 0)
    assert.deepEqual(layoutBatch(recovered), {
        expected_versions: { desktop: latest.layout_versions.desktop, mobile: versions.mobile },
        items: [
            { id: "a", layout: { desktop: rect(1, 0) } },
            { id: "b", layout: { desktop: rect(0, 0) } },
            { id: "c", layout: { mobile: rect(1, 9) } },
        ],
    })
    const unknown = rebaseDashboardDraft(draft, latest)
    assert.deepEqual(draftConflicts(unknown).map(it => [it.point, it.id]), [["desktop", "a"]])
    assert.ok(layoutBatch(unknown).items.some(it => it.id === "c"))
})

test("membership changes preserve unaffected drafts and defer only newly blocked positions", () => {
    const original = snapshot([single("a", rect(0, 0)), single("b", rect(1, 0))])
    let draft = changeDraft(dashboardDraft(original), "desktop", { a: rect(0, 5), b: rect(1, 5) })
    draft = changeDraft(draft, "mobile", { a: rect(0, 7) })
    const added = single("new", rect(0, 5), rect(0, 6), rect(0, 6))
    const rebased = rebaseDashboardDraft(draft, snapshot([original.items[0], added]), undefined, "b")
    assert.deepEqual(draftConflicts(rebased).map(it => [it.point, it.id]), [["desktop", "a"]])
    assert.deepEqual(layoutBatch(rebased).items, [{ id: "a", layout: { mobile: rect(0, 7) } }])
    assert.deepEqual(draftItems(rebased)[1], added)
})

test("container settings submit permitted changed fields and preserve null versus untagged filtering", () => {
    assert.deepEqual(containerViews("event"), ["calendar", "single"])
    for (const type of ["note", "file", "form"]) assert.deepEqual(containerViews(type), ["table", "catalog", "single"])
    const base = containerSettings({ view: "table", title: "Notes" })
    const tagged = changeFilterTags(base, ["tag", "tag"])
    assert.deepEqual(settingsPatch("table", base, tagged), { filter_tags: ["tag"], filter_match: "any" })
    assert.deepEqual(settingsPatch("table", tagged, changeFilterTags(tagged, [])), { filter_tags: [], filter_match: null })
    assert.deepEqual(settingsPatch("table", tagged, changeFilterMatch(tagged, "none")), { filter_tags: [], filter_match: "none" })
    assert.deepEqual(settingsPatch("calendar", base, { ...base, filter_query: "ignored", sort: "tags" }), {})
    assert.deepEqual(settingsPatch("single", { title: "Tile", item_id: "one" },
        { title: "Tile", item_id: null, filter_match: "none" }), { item_id: null })
    assert.equal(settingsConflict(base, { ...base, title: "Changed elsewhere" }, { filter_query: "draft" }), false)
    assert.equal(settingsConflict(base, { ...base, title: "Changed elsewhere" }, { title: "My draft" }), true)
    assert.equal(settingsMatch(tagged, { filter_tags: ["tag"], filter_match: "any" }), true)
})
