import { calcGridItemPosition, collides } from "react-grid-layout/core"

export const MAX_CONTAINER_HEIGHT = 100
export const MAX_CONTAINERS_PER_USER = 30
export const MAX_DASHBOARD_ROWS = MAX_CONTAINERS_PER_USER * MAX_CONTAINER_HEIGHT
export const DASHBOARD_COLUMNS = { desktop: 12, tablet: 6, mobile: 2 }
export const DEFAULT_GRID_WIDTH = { desktop: 1024, tablet: 640, mobile: 288 }
export const DASHBOARD_ROW_HEIGHT = 88
export const DASHBOARD_GAP = 12

// These larger bounds describe the API, including rectangles the UI needs to repair.
const MAX_STORED_HEIGHT = 900
const MAX_STORED_EDGE = 27_000
const viewMinimums = {
    table: { width: 272, height: 240, ratio: 2 },
    catalog: { width: 248, height: 240 },
    single: { width: 0, height: 0 },
    calendar: { width: 280, height: 360 },
}
const widthTolerance = 12
const singleMaxWidth = { desktop: 340, tablet: 340, mobile: 420 }
const singleWidthTolerance = 16
const tableRatioTolerance = 0.1
const rowStride = DASHBOARD_ROW_HEIGHT + DASHBOARD_GAP

export class InvalidDashboardLayout extends Error {}

export function dashboardBreakpoint(width) {
    if (width >= 1024) return "desktop"
    return width >= 640 ? "tablet" : "mobile"
}

export function dashboardGridConfig(breakpoint) {
    return {
        cols: DASHBOARD_COLUMNS[breakpoint],
        rowHeight: DASHBOARD_ROW_HEIGHT,
        margin: [DASHBOARD_GAP, DASHBOARD_GAP],
        containerPadding: [0, 0],
        maxRows: MAX_DASHBOARD_ROWS,
    }
}

export function dashboardGridItems(items, breakpoint, editing = false) {
    return items.map(({ id, view, layout }) => ({
        i: id, ...rectangleOf(layout[breakpoint]), minW: 1, minH: 1, static: !editing,
        maxW: view === "single" ? Math.min(3, DASHBOARD_COLUMNS[breakpoint]) : DASHBOARD_COLUMNS[breakpoint],
        maxH: view === "single" ? 2 : MAX_CONTAINER_HEIGHT,
    }))
}

export function rectangleOf({ x, y, w, h }) {
    return { x, y, w, h }
}

export function sameRectangle(left, right) {
    return left?.x === right?.x && left?.y === right?.y && left?.w === right?.w && left?.h === right?.h
}

function storedRectangle(rectangle) {
    const { x, y, w, h } = rectangle ?? {}
    return [x, y, w, h].every(Number.isSafeInteger) && x >= 0 && y >= 0 &&
        w >= 1 && h >= 1 && h <= MAX_STORED_HEIGHT && x + w <= MAX_STORED_EDGE && y + h <= MAX_STORED_EDGE
}

function heightRange(view, config, x, w, tolerant) {
    const { width, height, ratio } = viewMinimums[view]
    const pixels = calcGridItemPosition(config, x, 0, w, 1).width
    if (view === "single") {
        if (w > Math.min(3, config.cols)) return null
        // A two-column phone tile needs room to stay expanded at common phone widths.
        const maxWidth = singleMaxWidth[dashboardBreakpoint(config.containerWidth)]
        if (pixels > maxWidth + (tolerant ? singleWidthTolerance : 0)) return w === 1 ? [1, 1] : null
        return [1, 2]
    }
    const minWidth = Math.min(config.containerWidth, width) - (tolerant ? widthTolerance : 0)
    if (pixels < minWidth) return null
    const ratioHeight = ratio ? pixels / (ratio + (tolerant ? tableRatioTolerance : 0)) : 0
    const min = Math.max(1, Math.ceil((Math.max(height, ratioHeight) + DASHBOARD_GAP) / rowStride))
    return min <= MAX_CONTAINER_HEIGHT ? [min, MAX_CONTAINER_HEIGHT] : null
}

function validRectangle(rectangle, view, config, tolerant) {
    if (!storedRectangle(rectangle)) return false
    const { x, y, w, h } = rectangle
    if (x + w > config.cols || y + h > MAX_DASHBOARD_ROWS) return false
    const range = heightRange(view, config, x, w, tolerant)
    return !!range && h >= range[0] && h <= range[1]
}

function collision(left, leftId, right, rightId) {
    return collides({ ...left, i: leftId }, { ...right, i: rightId })
}

export function planDashboardGesture(items, breakpoint, id, target, allowSwap, width = DEFAULT_GRID_WIDTH[breakpoint]) {
    const item = items.find(item => item.id === id)
    if (!item) return null
    const source = item.layout[breakpoint]
    const config = { ...dashboardGridConfig(breakpoint), containerWidth: width }
    const positionOnly = source.w === target.w && source.h === target.h
    if (!validRectangle(target, item.view, config, positionOnly)) return null
    const others = items.filter(other => other.id !== id)
    const hits = others.filter(other => collision(target, id, other.layout[breakpoint], other.id))
    if (!hits.length) return { [id]: rectangleOf(target) }
    if (!allowSwap || hits.length !== 1) return null

    const [partner] = hits
    const destination = partner.layout[breakpoint]
    // Validate the exchanged anchors as a pair. Sizes belong to the containers.
    const first = { ...source, x: destination.x, y: destination.y }
    const second = { ...destination, x: source.x, y: source.y }
    if (!validRectangle(first, item.view, config, true) || !validRectangle(second, partner.view, config, true) ||
        collision(first, id, second, partner.id) ||
        others.some(other => other.id !== partner.id &&
            (collision(first, id, other.layout[breakpoint], other.id) ||
                collision(second, partner.id, other.layout[breakpoint], other.id)))) return null
    return { [id]: first, [partner.id]: second }
}

function clamp(value, min, max) {
    return Math.max(min, Math.min(value, max))
}

function compareScores(left, right) {
    for (let index = 0; index < left.length; index++) {
        if (left[index] !== right[index]) return left[index] - right[index]
    }
    return 0
}

// Obstacles are sorted by y. Merge their row intervals in this horizontal span.
function freeGaps(obstacles, x, w) {
    const gaps = []
    let y = 0
    for (const rect of obstacles) {
        if (rect.y >= MAX_DASHBOARD_ROWS) break
        if (rect.x >= x + w || rect.x + rect.w <= x) continue
        if (rect.y > y) gaps.push([y, rect.y])
        y = Math.max(y, rect.y + rect.h)
    }
    if (y < MAX_DASHBOARD_ROWS) gaps.push([y, MAX_DASHBOARD_ROWS])
    return gaps
}

function findPlacement(view, config, rectangles, original) {
    const obstacles = [...rectangles].sort((a, b) => a.y - b.y)
    const origin = calcGridItemPosition(config, original.x, original.y, original.w, original.h)
    let best
    for (let w = 1; w <= config.cols; w++) {
        for (let x = 0; x + w <= config.cols; x++) {
            const range = heightRange(view, config, x, w, false)
            if (!range) continue
            const [min, maximum] = range
            for (const [start, end] of freeGaps(obstacles, x, w)) {
                const max = Math.min(maximum, end - start)
                if (max < min) continue
                // The score is piecewise linear in height. It can turn only where
                // the height matches the original or the original anchor stops fitting.
                const heights = new Set([min, max, clamp(original.h, min, max),
                    clamp(end - original.y, min, max)])
                for (const h of heights) {
                    const y = clamp(original.y, start, end - h)
                    const rect = { x, y, w, h }
                    const pixels = calcGridItemPosition(config, x, y, w, h)
                    const score = [
                        Math.abs(pixels.width - origin.width) + Math.abs(pixels.height - origin.height) +
                        Math.abs(pixels.left - origin.left) + Math.abs(pixels.top - origin.top),
                        y, x, h, w,
                    ]
                    if (!best || compareScores(score, best.score) < 0) best = { rect, score }
                }
            }
        }
    }
    return best?.rect
}

function findInitialPlacement(view, config, rectangles, viewport) {
    const obstacles = [...rectangles].sort((a, b) => a.y - b.y)
    // A tile ends before the trailing gap. Only rank it as visible if the whole tile fits.
    const firstVisible = viewport ? Math.max(0, Math.ceil(viewport.top / rowStride)) : 0
    const visibleEnd = viewport ? Math.floor((viewport.bottom + DASHBOARD_GAP) / rowStride) : MAX_DASHBOARD_ROWS
    const firstBelow = viewport ? Math.max(0, Math.ceil(viewport.bottom / rowStride)) : MAX_DASHBOARD_ROWS
    let best
    for (let w = 1; w <= config.cols; w++) {
        for (let x = 0; x + w <= config.cols; x++) {
            const range = heightRange(view, config, x, w, false)
            if (!range) continue
            const [h] = range
            for (const [start, end] of freeGaps(obstacles, x, w)) {
                if (start + h > end) continue
                const visible = Math.max(start, firstVisible)
                const below = Math.max(start, firstBelow)
                const fitsVisible = visible + h <= Math.min(end, visibleEnd)
                const fitsBelow = below + h <= end
                // At the row limit, use a remaining gap before reporting that the grid is full.
                const y = fitsVisible ? visible : fitsBelow ? below : start
                const score = [fitsVisible ? 0 : fitsBelow ? 1 : 2, w * h, y, x]
                if (!best || compareScores(score, best.score) < 0) best = { rect: { x, y, w, h }, score }
            }
        }
    }
    return best?.rect
}

export function previewDashboardLayout(items, breakpoint, width, changes = {}) {
    const config = { ...dashboardGridConfig(breakpoint), containerWidth: width }
    const rectangles = new Map()
    const repairs = {}
    const affected = []
    const unplaced = []
    // Explicit edits get first claim on their already-reviewed positions.
    const ordered = [...items].sort((a, b) => Number(!!changes[b.id]) - Number(!!changes[a.id]) ||
        a.layout[breakpoint].y - b.layout[breakpoint].y || a.layout[breakpoint].x - b.layout[breakpoint].x ||
        a.id.localeCompare(b.id))
    for (const item of ordered) {
        const original = item.layout[breakpoint]
        if (validRectangle(original, item.view, config, true) &&
            ![...rectangles].some(([id, rect]) => collision(original, item.id, rect, id))) {
            rectangles.set(item.id, original)
        } else affected.push(item)
    }
    for (const item of affected) {
        const next = findPlacement(item.view, config, rectangles.values(), item.layout[breakpoint])
        if (next) {
            rectangles.set(item.id, next)
            repairs[item.id] = next
        } else unplaced.push(item)
    }
    return {
        items: items.filter(item => rectangles.has(item.id)).map(item => ({
            ...item, layout: { ...item.layout, [breakpoint]: rectangles.get(item.id) },
        })),
        repairs, unplaced,
    }
}

export function recoveryPlacement(item, items, breakpoint, width, rectangle) {
    const config = { ...dashboardGridConfig(breakpoint), containerWidth: width }
    const others = items.filter(other => other.id !== item.id)
    if (!rectangle) return findPlacement(item.view, config, others.map(other => other.layout[breakpoint]), item.layout[breakpoint])
    if (validRectangle(rectangle, item.view, config, false) &&
        !others.some(other => collision(rectangle, item.id, other.layout[breakpoint], other.id))) return rectangle
    return null
}

export function initialDashboardLayout(view, saved, drafts, widths, viewport) {
    const layout = {}
    for (const [point, referenceWidth] of Object.entries(DEFAULT_GRID_WIDTH)) {
        const width = widths[point] ?? referenceWidth
        const config = { ...dashboardGridConfig(point), containerWidth: width }
        const rectangles = [...saved, ...drafts[point]].map(item => item.layout[point])
        const rectangle = findInitialPlacement(view, config, rectangles, point === viewport?.breakpoint ? viewport : undefined)
        if (!rectangle) return { blocked: point }
        layout[point] = rectangle
    }
    return { layout }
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

    // Snapshot validation matches the API, including temporary placements after a partial save.
    for (const breakpoint of Object.keys(DASHBOARD_COLUMNS)) {
        const version = snapshot.layout_versions?.[breakpoint]
        if (typeof version !== "string" || !/^[a-f0-9]{64}$/.test(version)) {
            throw new InvalidDashboardLayout("Expected a saved layout version for each breakpoint.")
        }
        const placed = []
        for (const { id, layout } of snapshot.items) {
            if (!storedRectangle(layout?.[breakpoint])) {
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
