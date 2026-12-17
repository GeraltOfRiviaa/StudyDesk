import assert from "node:assert/strict"
import { test } from "node:test"
import {
    DASHBOARD_COLUMNS, InvalidDashboardLayout, dashboardBreakpoint, dashboardGridItems, initialDashboardLayout,
    planDashboardGesture, previewDashboardLayout, validateDashboardSnapshot,
} from "../src/lib/dashboardLayout.js"

function snapshot() {
    return {
        layout_versions: { desktop: "a".repeat(64), tablet: "b".repeat(64), mobile: "c".repeat(64) },
        items: [{
            id: "000000000000000000000001", type: "note", title: "Study notes", view: "table",
            layout: {
                desktop: { x: 5, y: 8, w: 3, h: 2 },
                tablet: { x: 1, y: 9, w: 3, h: 2 },
                mobile: { x: 0, y: 2_900, w: 2, h: 100 },
            },
        }],
    }
}

test("grid width selects independently saved rectangles without changing the snapshot", () => {
    const saved = snapshot()
    assert.equal(validateDashboardSnapshot(saved), saved)
    for (const [width, breakpoint, columns] of [
        [1024, "desktop", 12], [1023, "tablet", 6], [640, "tablet", 6], [639, "mobile", 2],
    ]) {
        assert.equal(dashboardBreakpoint(width), breakpoint)
        assert.equal(DASHBOARD_COLUMNS[breakpoint], columns)
        const [item] = dashboardGridItems(saved.items, breakpoint)
        const { x, y, w, h } = saved.items[0].layout[breakpoint]
        assert.deepEqual(item, { i: saved.items[0].id, x, y, w, h, minW: 1,
            minH: 1, maxW: columns, maxH: 100, static: true })
        item.y = 0
        assert.equal(saved.items[0].layout[breakpoint].y, y)
    }
})

const rect = (x, y, w = 1, h = 1) => ({ x, y, w, h })
const itemAt = (id, view, rectangle) => ({
    id, type: view === "calendar" ? "event" : "note", title: id, view,
    layout: Object.fromEntries(Object.keys(DASHBOARD_COLUMNS).map(point => [point, rectangle])),
})

test("snapshot validation accepts visual violations but enforces numerical bounds", () => {
    const saved = snapshot()
    saved.items[0].layout = itemAt("legacy", "table", rect(26_990, 26_100, 10, 900)).layout
    assert.equal(validateDashboardSnapshot(saved), saved)

    for (const changes of [{ h: 901, y: 0 }, { y: 26_101 }, { x: 26_991 }, { w: 0 }, { h: 0 }, { y: 2.5 }]) {
        const invalid = structuredClone(saved)
        Object.assign(invalid.items[0].layout.desktop, changes)
        assert.throws(() => validateDashboardSnapshot(invalid), InvalidDashboardLayout)
    }
})

test("Table resize uses nominal proportions while a saved size has width and aspect-ratio tolerance", () => {
    const item = itemAt("table", "table", rect(0, 0, 6, 3))
    const preview = width => previewDashboardLayout([item], "desktop", width)
    assert.deepEqual(preview(1200).repairs, {})
    assert.deepEqual(preview(1220).repairs, {})
    assert.equal(planDashboardGesture([item], "desktop", item.id, rect(0, 0, 7, 3), false, 1220), null)
    assert.ok(planDashboardGesture([item], "desktop", item.id, rect(0, 1, 6, 3), true, 1220))
    assert.ok(preview(1280).repairs.table)
    assert.deepEqual(preview(1220).repairs, {})
    assert.deepEqual(item.layout.desktop, rect(0, 0, 6, 3))

    const narrow = itemAt("narrow", "table", rect(0, 0, 3, 3))
    assert.deepEqual(previewDashboardLayout([narrow], "desktop", 1082).repairs, {})
    assert.ok(previewDashboardLayout([narrow], "desktop", 1050).repairs.narrow)
})

test("recovering near the row limit preserves valid tiles and picks a deterministic nearest gap", () => {
    const tiles = Array.from({ length: 28 }, (_, index) => itemAt(String(index), "catalog", rect(0, index * 100, 12, 100)))
    tiles.push(itemAt("tail", "catalog", rect(0, 2803, 12, 100)))
    const legacy = itemAt("legacy", "table", rect(14, 2801))
    tiles.push(legacy)
    const preview = previewDashboardLayout(tiles, "desktop", 1200)
    assert.deepEqual(preview.repairs, { legacy: rect(9, 2800, 3, 3) })
    assert.deepEqual(previewDashboardLayout(tiles.toReversed(), "desktop", 1200).repairs, preview.repairs)
    assert.deepEqual(legacy.layout.desktop, rect(14, 2801))
    for (const tile of tiles.slice(0, -1)) {
        assert.deepEqual(preview.items.find(item => item.id === tile.id).layout, tile.layout)
    }
    // On an extremely wide grid even one column requires at least six table rows.
    const blocked = Array.from({ length: 29 }, (_, index) =>
        itemAt(String(index), "catalog", rect(0, index * 100 + index * 3 + Math.min(index, 14), 12, 100)))
    const full = previewDashboardLayout([...blocked, legacy], "desktop", 12000)
    assert.deepEqual(full.unplaced.map(tile => tile.id), ["legacy"])
    assert.equal(full.items.length, 29)
})

test("initial placement uses all three widths and avoids both saved and draft rectangles", () => {
    const saved = itemAt("saved", "catalog", rect(0, 0, 2, 4))
    const draft = itemAt("draft", "catalog", rect(2, 0, 3, 4))
    const result = initialDashboardLayout("calendar", [saved], {
        desktop: [draft], tablet: [], mobile: [],
    }, { desktop: 1200, tablet: 760, mobile: 288 }, { breakpoint: "desktop", top: 0, bottom: 388 })
    assert.deepEqual(result.layout, { desktop: rect(5, 0, 3, 4), tablet: rect(2, 0, 3, 4), mobile: rect(0, 4, 2, 4) })
    const bottom = itemAt("bottom", "catalog", rect(0, 2900, 12, 100))
    const gap = initialDashboardLayout("calendar", [bottom], {
        desktop: [], tablet: [], mobile: [],
    }, {})
    assert.deepEqual(gap.layout.desktop, rect(0, 0, 4, 4))
})

test("initial placement uses a compact interior gap and skips partially visible rows", () => {
    const saved = [
        itemAt("left", "catalog", rect(0, 4, 5, 4)),
        itemAt("right", "catalog", rect(8, 4, 4, 4)),
        itemAt("top", "catalog", rect(5, 4, 3, 1)),
    ]
    const { layout } = initialDashboardLayout("table", saved, { desktop: [], tablet: [], mobile: [] },
        { desktop: 1200 }, { breakpoint: "desktop", top: 405, bottom: 788 })
    assert.deepEqual(layout.desktop, rect(5, 5, 3, 3))
})

test("initial placement starts below the viewport when no whole tile fits inside it", () => {
    const saved = [itemAt("full", "catalog", rect(0, 0, 12, 3))]
    const { layout } = initialDashboardLayout("table", saved, { desktop: [], tablet: [], mobile: [] },
        { desktop: 1200 }, { breakpoint: "desktop", top: 0, bottom: 480 })
    assert.deepEqual(layout.desktop, rect(0, 5, 3, 3))
})

test("snapshot validation checks collisions, missing rectangles and versions in inactive layouts", () => {
    const saved = snapshot()
    const [existing] = saved.items
    const second = structuredClone(existing)
    second.id = "000000000000000000000002"
    second.layout.desktop.y += 2
    second.layout.tablet.y += 2
    second.layout.mobile.y = 0
    saved.items.push(second)
    assert.equal(validateDashboardSnapshot(saved), saved)
    second.layout.tablet.y--
    assert.throws(() => validateDashboardSnapshot(saved), /overlap/)
    second.layout.tablet.y++
    delete second.layout.tablet
    assert.throws(() => validateDashboardSnapshot(saved), InvalidDashboardLayout)
    second.layout.tablet = { ...existing.layout.tablet, y: 20 }
    delete saved.layout_versions.tablet
    assert.throws(() => validateDashboardSnapshot(saved), /version/)
})
