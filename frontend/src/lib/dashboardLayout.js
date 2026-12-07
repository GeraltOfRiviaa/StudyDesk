import { collides } from "react-grid-layout/core"

export const MAX_CONTAINER_HEIGHT = 100
export const MAX_CONTAINERS_PER_USER = 30
export const MAX_DASHBOARD_ROWS = MAX_CONTAINERS_PER_USER * MAX_CONTAINER_HEIGHT
export const DASHBOARD_COLUMNS = { desktop: 8, tablet: 4, mobile: 2 }
export const DASHBOARD_ROW_HEIGHT = 88
export const DASHBOARD_GAP = 12

const viewMinimums = {
    table: { desktop: [3, 2], tablet: [3, 2], mobile: [2, 2] },
    catalog: { desktop: [2, 2], tablet: [2, 2], mobile: [2, 2] },
    single: { desktop: [1, 1], tablet: [1, 1], mobile: [1, 1] },
    calendar: { desktop: [4, 4], tablet: [4, 4], mobile: [2, 4] },
}

export class InvalidDashboardLayout extends Error {}

export function dashboardBreakpoint(width) {
    if (width >= 1024) return "desktop"
    return width >= 640 ? "tablet" : "mobile"
}

export function dashboardGridItems(items, breakpoint, editing = false) {
    return items.map(({ id, view, layout }) => {
        const [minW, minH] = viewMinimums[view][breakpoint]
        const single = view === "single"
        const { x, y, w, h } = layout[breakpoint]
        return {
            i: id, x, y, w, h, minW, minH, static: !editing,
            maxW: single ? 2 : DASHBOARD_COLUMNS[breakpoint],
            maxH: single ? 2 : MAX_CONTAINER_HEIGHT,
        }
    })
}

export function rectangleOf({ x, y, w, h }) {
    return { x, y, w, h }
}

export function sameRectangle(left, right) {
    return left?.x === right?.x && left?.y === right?.y && left?.w === right?.w && left?.h === right?.h
}

function validRectangle(rectangle, view, breakpoint) {
    const { x, y, w, h } = rectangle ?? {}
    const [minW, minH] = viewMinimums[view][breakpoint]
    return [x, y, w, h].every(Number.isInteger) && x >= 0 && y >= 0 &&
        w >= minW && h >= minH && x + w <= DASHBOARD_COLUMNS[breakpoint] &&
        h <= MAX_CONTAINER_HEIGHT && y + h <= MAX_DASHBOARD_ROWS &&
        (view !== "single" || (w <= 2 && h <= 2))
}

function collision(left, leftId, right, rightId) {
    return collides({ ...left, i: leftId }, { ...right, i: rightId })
}

export function planDashboardGesture(items, breakpoint, id, target, allowSwap) {
    const item = items.find(item => item.id === id)
    if (!item || !validRectangle(target, item.view, breakpoint)) return null
    const others = items.filter(other => other.id !== id)
    const hits = others.filter(other => collision(target, id, other.layout[breakpoint], other.id))
    if (!hits.length) return { [id]: rectangleOf(target) }
    if (!allowSwap || hits.length !== 1) return null

    const [partner] = hits
    const source = item.layout[breakpoint]
    const destination = partner.layout[breakpoint]
    // Validate the exchanged anchors as a pair. Sizes belong to the containers.
    const first = { ...source, x: destination.x, y: destination.y }
    const second = { ...destination, x: source.x, y: source.y }
    if (!validRectangle(first, item.view, breakpoint) || !validRectangle(second, partner.view, breakpoint) ||
        collision(first, id, second, partner.id) ||
        others.some(other => other.id !== partner.id &&
            (collision(first, id, other.layout[breakpoint], other.id) ||
                collision(second, partner.id, other.layout[breakpoint], other.id)))) return null
    return { [id]: first, [partner.id]: second }
}

export function validateDashboardSnapshot(snapshot) {
    if (!Array.isArray(snapshot?.items) || snapshot.items.length > MAX_CONTAINERS_PER_USER) {
        throw new InvalidDashboardLayout("Expected a container list.")
    }

    const ids = new Set()
    for (const item of snapshot.items) {
        if (typeof item?.id !== "string" || !item.id || ids.has(item.id) ||
            typeof item.title !== "string" || !Object.hasOwn(viewMinimums, item.view) ||
            !["note", "file", "form", "event"].includes(item.type)) {
            throw new InvalidDashboardLayout("Expected distinct containers with supported views.")
        }
        ids.add(item.id)
    }

    // Validate every saved breakpoint before the grid can clamp or reposition any rectangle.
    for (const breakpoint of Object.keys(DASHBOARD_COLUMNS)) {
        const version = snapshot.layout_versions?.[breakpoint]
        if (typeof version !== "string" || !/^[a-f0-9]{64}$/.test(version)) {
            throw new InvalidDashboardLayout("Expected a saved layout version for each breakpoint.")
        }
        const placed = []
        for (const { id, view, layout } of snapshot.items) {
            if (!validRectangle(layout?.[breakpoint], view, breakpoint)) {
                throw new InvalidDashboardLayout("A saved container is outside its layout limits.")
            }
            const rectangle = { i: id, ...rectangleOf(layout[breakpoint]) }
            if (placed.some(other => collides(rectangle, other))) {
                throw new InvalidDashboardLayout("Saved containers overlap.")
            }
            placed.push(rectangle)
        }
    }
    return snapshot
}
