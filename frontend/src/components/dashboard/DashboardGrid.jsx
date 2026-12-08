import { lazy, Suspense, useCallback, useRef, useState } from "react"
import { GridLayout, useContainerWidth } from "react-grid-layout"
import { calcXYRaw, noCompactor } from "react-grid-layout/core"
import { DashboardContainer } from "@/components/dashboard/DashboardContainer"
import { DashboardTable } from "@/components/dashboard/DashboardTable"
import { DashboardCatalog } from "@/components/dashboard/DashboardCatalog"
import { hasFilterDraft } from "@/lib/dashboardSettings"
import { DASHBOARD_COLUMNS, DASHBOARD_GAP, DASHBOARD_ROW_HEIGHT, MAX_DASHBOARD_ROWS,
    dashboardBreakpoint, dashboardGridItems, planDashboardGesture, rectangleOf, sameRectangle } from "@/lib/dashboardLayout"
import "./dashboardGrid.css"

const fixedCompactor = { ...noCompactor, preventCollision: true }
const disabled = { enabled: false }
// React Grid Layout can still render resize handles with resizing disabled.
const resizeDisabled = { enabled: false, handles: [] }
const dragEnabled = { enabled: true, handle: "[data-dashboard-grip]", bounded: false, enableUserSelectHack: false }
const resizeEnabled = { enabled: true, handles: ["se"], enableUserSelectHack: false }
const arrows = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] }
const DashboardCalendar = lazy(() => import("./DashboardCalendar").then(module => ({ default: module.DashboardCalendar })))
const listingViews = { table: DashboardTable, catalog: DashboardCatalog, calendar: DashboardCalendar }

function ListingSlot({ id, register }) {
    const ref = useCallback(node => {
        register(id, node)
        if (node) return () => register(id, null)
    }, [id, register])
    return <div ref={ref} className="h-full" />
}

function EditingGrid({ items, width, breakpoint, editing, working, onChange, onRejected, onSettings, onRemove,
    registerSlot, listingDrafts }) {
    const grab = useRef(null)
    const resizeTarget = useRef(null)
    const [reset, setReset] = useState(0)
    const [swapTarget, setSwapTarget] = useState(null)
    const gridConfig = {
        cols: DASHBOARD_COLUMNS[breakpoint],
        rowHeight: DASHBOARD_ROW_HEIGHT,
        margin: [DASHBOARD_GAP, DASHBOARD_GAP],
        containerPadding: [0, 0],
        maxRows: MAX_DASHBOARD_ROWS,
    }

    function captureGrip(event, id) {
        if (!event.isPrimary || event.button !== 0) return
        const bounds = event.currentTarget.closest("[data-container-id]").getBoundingClientRect()
        grab.current = { id, x: event.clientX - bounds.left, y: event.clientY - bounds.top }
    }

    function intendedDrop(event, node, source) {
        const offset = grab.current
        const pointer = event?.changedTouches?.[0] ?? event
        if (!offset || offset.id !== source?.i || !node || !Number.isFinite(pointer?.clientX)) return null
        if (event.type === "touchcancel" || event.type === "pointercancel") return null
        const bounds = node.parentElement.getBoundingClientRect()
        // GridLayout's reported rectangle already reflects its collision checks.
        // Use the pointer and original grab point to find the intended blocked cell.
        const position = calcXYRaw({ ...gridConfig, containerWidth: width },
            pointer.clientY - bounds.top - offset.y, pointer.clientX - bounds.left - offset.x)
        const rectangle = items.find(item => item.id === source.i)?.layout[breakpoint]
        return rectangle ? planDashboardGesture(items, breakpoint, source.i, { ...rectangle, ...position }, true) : null
    }

    function showSwap(_layout, source, _moved, _placeholder, event, node) {
        const plan = intendedDrop(event, node, source)
        setSwapTarget(plan ? Object.keys(plan).find(id => id !== source.i) ?? null : null)
    }

    function commitDrag(_layout, source, moved, _placeholder, event, node) {
        const plan = intendedDrop(event, node, source)
        grab.current = null
        setSwapTarget(null)
        if (!editing) return
        if (plan) {
            onChange(breakpoint, plan)
            if (sameRectangle(plan[source.i], source) && !sameRectangle(plan[source.i], moved)) setReset(value => value + 1)
        } else {
            setReset(value => value + 1)
            onRejected()
        }
    }

    function commitSize(_layout, source, resized, _placeholder, event) {
        const target = resizeTarget.current ?? resized
        resizeTarget.current = null
        if (!editing || !source || !target) return
        const plan = event?.type !== "touchcancel" && planDashboardGesture(items, breakpoint, source.i, rectangleOf(target), false)
        if (plan) onChange(breakpoint, plan)
        else {
            setReset(value => value + 1)
            onRejected()
        }
    }

    function handleGripKeys(event, item) {
        if (!Object.hasOwn(arrows, event.key)) return
        event.preventDefault()
        const [dx, dy] = arrows[event.key]
        const current = item.layout[breakpoint]
        const target = event.shiftKey ? { ...current, w: current.w + dx, h: current.h + dy }
            : { ...current, x: current.x + dx, y: current.y + dy }
        const plan = planDashboardGesture(items, breakpoint, item.id, target, !event.shiftKey)
        if (plan) onChange(breakpoint, plan)
        else onRejected()
    }

    return (
        <GridLayout
            width={width}
            key={reset}
            layout={dashboardGridItems(items, breakpoint, editing && !working)}
            gridConfig={gridConfig}
            compactor={fixedCompactor}
            dragConfig={editing && !working ? dragEnabled : disabled}
            resizeConfig={editing && !working ? resizeEnabled : resizeDisabled}
            dropConfig={disabled}
            onDrag={editing ? showSwap : undefined}
            onDragStop={editing ? commitDrag : undefined}
            onResizeStart={() => { resizeTarget.current = null }}
            onResize={(_layout, _source, resized) => {
                // The stop event can arrive before GridLayout renders its last accepted size.
                resizeTarget.current = resized && rectangleOf(resized)
            }}
            onResizeStop={editing ? commitSize : undefined}
        >
            {items.map(item => (
                <div key={item.id} data-container-id={item.id} data-swap-target={swapTarget === item.id || undefined}>
                    <DashboardContainer item={item} editing={editing} disabled={working}
                        slot={hasFilterDraft(item.view) ? <ListingSlot id={item.id} register={registerSlot} /> : undefined}
                        initialTagIds={item.view === "table" ? listingDrafts.get(item).draft.filter_tags : undefined}
                        grip={{
                            onPointerDown: event => captureGrip(event, item.id),
                            onKeyDown: event => handleGripKeys(event, item),
                        }}
                        onSettings={event => onSettings(item, event)} onRemove={event => onRemove(item, event)} />
                </div>
            ))}
        </GridLayout>
    )
}

export function DashboardGrid(props) {
    const { width, mounted, containerRef } = useContainerWidth({ measureBeforeMount: true })
    const [slots, setSlots] = useState({})
    const registerSlot = useCallback((id, node) => setSlots(previous => {
        if (node) return previous[id] === node ? previous : { ...previous, [id]: node }
        const next = { ...previous }
        delete next[id]
        return next
    }), [])
    const breakpoint = dashboardBreakpoint(width)
    return (
        <div ref={containerRef} data-dashboard-grid data-breakpoint={breakpoint} data-editing={props.editing || undefined}>
            {mounted && width > 0 && (
                <EditingGrid key={breakpoint} {...props} width={width} breakpoint={breakpoint} registerSlot={registerSlot} />
            )}
            {props.items.filter(item => hasFilterDraft(item.view)).map(item => {
                const Listing = listingViews[item.view]
                return (
                    <Suspense key={item.id} fallback={null}>
                        <Listing item={item} slot={slots[item.id]} listingDrafts={props.listingDrafts} working={props.working} />
                    </Suspense>
                )
            })}
        </div>
    )
}
