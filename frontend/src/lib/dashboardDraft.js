import i18n from "../i18n/index.js"
import { collides } from "react-grid-layout/core"
import { DASHBOARD_COLUMNS, sameRectangle } from "./dashboardLayout.js"

const breakpoints = Object.keys(DASHBOARD_COLUMNS)

export function dashboardDraft(base) {
    return { base, changes: {}, conflicts: {} }
}

export function draftItems(draft) {
    return draft.base.items.map(item => ({
        ...item,
        layout: Object.fromEntries(breakpoints.map(point => [
            point, draft.changes[point]?.[item.id] ?? item.layout[point],
        ])),
    }))
}

export function changeDraft(draft, point, rectangles) {
    const changes = { ...draft.changes[point] }
    const conflicts = { ...draft.conflicts[point] }
    for (const [id, rect] of Object.entries(rectangles)) {
        const saved = draft.base.items.find(item => item.id === id)?.layout[point]
        if (!saved) continue
        if (sameRectangle(saved, rect)) delete changes[id]
        else changes[id] = rect
        delete conflicts[id]
    }
    return { ...draft, changes: { ...draft.changes, [point]: changes }, conflicts: { ...draft.conflicts, [point]: conflicts } }
}

export function dismissLayoutConflict(draft, point, id) {
    const conflicts = { ...draft.conflicts[point] }
    delete conflicts[id]
    return { ...draft, conflicts: { ...draft.conflicts, [point]: conflicts } }
}

export function layoutBatch(draft) {
    const byId = new Map()
    const expected_versions = {}
    for (const point of breakpoints) {
        for (const [id, rect] of Object.entries(draft.changes[point] ?? {})) {
            if (!byId.has(id)) byId.set(id, { id, layout: {} })
            byId.get(id).layout[point] = rect
            expected_versions[point] = draft.base.layout_versions[point]
        }
    }
    return { expected_versions, items: [...byId.values()] }
}

export function draftConflicts(draft) {
    return breakpoints.flatMap(point => Object.entries(draft.conflicts[point] ?? {}).map(
        ([id, conflict]) => ({ point, id, ...conflict }),
    ))
}

export function rebaseDashboardDraft(draft, latest, interruption, removedId) {
    const next = dashboardDraft(latest)
    const items = new Map(latest.items.map(item => [item.id, item]))
    const old = new Map(draft.base.items.map(item => [item.id, item]))
    for (const point of breakpoints) {
        const changes = next.changes[point] = {}
        const conflicts = next.conflicts[point] = {}
        const confirmed = new Map((interruption?.confirmed ?? []).filter(step => step.breakpoint === point)
            .map(step => [step.id, step.rectangle]))
        const uncertain = interruption?.uncertain
        const proposed = { ...draft.changes[point] }
        for (const [id, conflict] of Object.entries(draft.conflicts[point] ?? {})) proposed[id] = conflict.rectangle
        for (const [id, rectangle] of Object.entries(proposed)) {
            if (id === removedId) continue
            const current = items.get(id)?.layout[point]
            const previousConflict = draft.conflicts[point]?.[id]
            const title = previousConflict?.title ?? old.get(id)?.title ?? "Container"
            const ours = sameRectangle(current, old.get(id)?.layout[point]) ||
                sameRectangle(current, confirmed.get(id)) ||
                (uncertain?.breakpoint === point && uncertain.id === id && sameRectangle(current, uncertain.rectangle))
            if (sameRectangle(current, rectangle)) continue
            if (!current) conflicts[id] = { rectangle, title, reason: i18n.t("dashboard:thisContainerRemoved"), missing: true }
            else if (!ours || previousConflict?.changed) {
                conflicts[id] = { rectangle, title, reason: i18n.t("dashboard:savedPositionChanged"), changed: true }
            } else changes[id] = rectangle
        }

        // Overlay all targets together so swaps survive readback. Recheck after putting
        // any blocked tile back at its saved position, where it may block another target.
        let blocked
        do {
            const rectangles = latest.items.map(item => ({ i: item.id, ...(changes[item.id] ?? item.layout[point]) }))
            blocked = rectangles.filter(rect => changes[rect.i] && rectangles.some(other => collides(rect, other)))
            for (const { i } of blocked) {
                conflicts[i] = { rectangle: changes[i], title: items.get(i).title, reason: i18n.t("dashboard:draftPositionOccupied") }
                delete changes[i]
            }
        } while (blocked.length)
    }
    return next
}
