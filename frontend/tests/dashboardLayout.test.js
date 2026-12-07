import assert from "node:assert/strict"
import { test } from "node:test"
import {
    DASHBOARD_COLUMNS, InvalidDashboardLayout, dashboardBreakpoint, dashboardGridItems, validateDashboardSnapshot,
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
        [1024, "desktop", 8], [1023, "tablet", 4], [640, "tablet", 4], [639, "mobile", 2],
    ]) {
        assert.equal(dashboardBreakpoint(width), breakpoint)
        assert.equal(DASHBOARD_COLUMNS[breakpoint], columns)
        const [item] = dashboardGridItems(saved.items, breakpoint)
        const { x, y, w, h } = saved.items[0].layout[breakpoint]
        assert.deepEqual(item, { i: saved.items[0].id, x, y, w, h, minW: breakpoint === "mobile" ? 2 : 3,
            minH: 2, maxW: columns, maxH: 100, static: true })
        item.y = 0
        assert.equal(saved.items[0].layout[breakpoint].y, y)
    }
})

test("snapshot validation enforces 100-unit containers, row 3000 and the view dimensions", () => {
    for (const breakpoint of Object.keys(DASHBOARD_COLUMNS)) {
        for (const changes of [{ h: 101 }, { y: 2901 }, { x: 1, w: DASHBOARD_COLUMNS[breakpoint] },
            { w: 1 }, { h: 1 }, { y: 2.5 }]) {
            const saved = snapshot()
            const rect = saved.items[0].layout[breakpoint]
            Object.assign(rect, { x: 0, y: 2900, h: 100 }, changes)
            assert.throws(() => validateDashboardSnapshot(saved), InvalidDashboardLayout)
        }
    }
    const saved = snapshot()
    saved.items[0].view = "single"
    for (const breakpoint of Object.keys(DASHBOARD_COLUMNS)) {
        saved.items[0].layout[breakpoint] = { x: 0, y: 2998, w: 2, h: 2 }
    }
    assert.equal(validateDashboardSnapshot(saved), saved)
    assert.equal(dashboardGridItems(saved.items, "desktop")[0].maxH, 2)
    saved.items[0].layout.tablet.w = 3
    assert.throws(() => validateDashboardSnapshot(saved), InvalidDashboardLayout)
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
