import { useTranslation } from "react-i18next"
import { lazy, Suspense, useCallback, useEffectEvent, useLayoutEffect, useRef, useState } from "react"
import { GridLayout } from "react-grid-layout"
import { calcGridItemPosition, calcWHRaw, calcXYRaw, noCompactor } from "react-grid-layout/core"
import { ContainerTitleInput, DashboardContainer } from "@/components/dashboard/DashboardContainer"
import { DashboardTable } from "@/components/dashboard/DashboardTable"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { DashboardCatalog } from "@/components/dashboard/DashboardCatalog"
import { hasFilterDraft } from "@/lib/dashboardSettings"
import { dashboardGridConfig, dashboardGridItems, planDashboardGesture, sameRectangle } from "@/lib/dashboardLayout"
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

function ListingSlot({ id, part, register }) {
    const ref = useCallback(node => {
        register(part, id, node)
        if (node) return () => register(part, id, null)
    }, [id, part, register])
    return <div ref={ref} className={part === "body" ? "h-full" : "flex"} />
}

function placementStyle(rectangle, config, invalid) {
    const { left, top, width, height } = calcGridItemPosition(config, rectangle.x, rectangle.y, rectangle.w, rectangle.h)
    if (!invalid) return { left, top, width, height }
    // Keep an invalid footprint visible at the edge, even if it is entirely outside the grid.
    const bottom = config.maxRows * (config.rowHeight + config.margin[1]) - config.margin[1]
    const x = Math.max(0, Math.min(config.containerWidth - 4, left))
    const y = Math.max(0, Math.min(bottom - 4, top))
    return {
        left: x, top: y,
        width: Math.max(4, Math.min(config.containerWidth, left + width) - x),
        height: Math.max(4, Math.min(bottom, top + height) - y),
    }
}

function EditingGrid({ items, width, breakpoint, editing, working, onChange, onRejected, onSettings, onRemove,
    registerSlot, titleFor, onRename }) {
    const gesture = useRef(null)
    const [reset, setReset] = useState(0)
    const [preview, setPreview] = useState(null)
    const gridConfig = dashboardGridConfig(breakpoint)
    const geometry = { ...gridConfig, containerWidth: width }
    const enabled = editing && !working

    const clearGesture = useCallback((resetGrid = false) => {
        gesture.current = null
        setPreview(null)
        if (resetGrid) setReset(value => value + 1)
    }, [])

    const refreshScrolledPreview = useEffectEvent(event => {
        const active = gesture.current
        if (!active?.started || event.target !== active.scrollArea) return
        // Edge scrolling moves the grid beneath a stationary pointer.
        const result = intendedPlacement(active.id, active.pointer)
        if (result) updatePreview(active.id, result, active.placeholder)
    })

    useLayoutEffect(() => {
        if (!enabled) return
        const controller = new AbortController()
        const options = { signal: controller.signal, capture: true }
        const cancel = event => {
            const active = gesture.current
            if (!active || (event.type === "pointercancel" && event.pointerId !== active.pointerId)) return
            clearGesture(active.started)
        }
        const escape = event => {
            if (event.key === "Escape" && gesture.current?.started) {
                event.preventDefault()
                cancel(event)
            }
        }
        const release = event => {
            const active = gesture.current
            if (!active || event.pointerId !== active.pointerId) return
            // GridLayout usually emits its stop callback later in this input event.
            // If it never starts or stops, discard any remaining gesture state.
            requestAnimationFrame(() => { if (gesture.current === active) cancel(event) })
        }
        window.addEventListener("pointercancel", cancel, options)
        window.addEventListener("touchcancel", cancel, options)
        window.addEventListener("pointerup", release, options)
        window.addEventListener("scroll", refreshScrolledPreview, options)
        // An element losing focus as the grip is pressed is part of normal input.
        window.addEventListener("blur", cancel, { signal: controller.signal })
        window.addEventListener("keydown", escape, options)
        return () => controller.abort()
    }, [clearGesture, enabled])

    useLayoutEffect(() => {
        if (!enabled && gesture.current) clearGesture(gesture.current.started)
    }, [clearGesture, enabled])

    function captureGesture(event, item) {
        if (!enabled || !event.isPrimary || event.button !== 0 || gesture.current?.started) return
        const mode = event.target.closest("[data-dashboard-grip]") ? "drag"
            : event.target.closest(".react-resizable-handle-se") ? "resize" : null
        if (!mode) return
        const grid = event.currentTarget.parentElement
        const bounds = grid.getBoundingClientRect()
        const original = item.layout[breakpoint]
        const pixels = calcGridItemPosition(geometry, original.x, original.y, original.w, original.h)
        gesture.current = {
            id: item.id, mode, original, grid, pixels, pointerId: event.pointerId, started: false,
            scrollArea: grid.closest("[data-dashboard-scroll]"),
            x: event.clientX - bounds.left, y: event.clientY - bounds.top,
        }
    }

    function intendedPlacement(id, pointer) {
        const active = gesture.current
        if (!active || active.id !== id || !Number.isFinite(pointer?.clientX)) return null
        const bounds = active.grid.getBoundingClientRect()
        const dx = pointer.clientX - bounds.left - active.x
        const dy = pointer.clientY - bounds.top - active.y
        // The raw pointer can request a destination that GridLayout rejected or clamped.
        // For the southeast handle, the original anchor stays fixed as size changes.
        const { original, pixels, mode } = active
        const target = mode === "drag"
            ? { ...original, ...calcXYRaw(geometry, pixels.top + dy, pixels.left + dx) }
            : { ...original, ...calcWHRaw(geometry, pixels.width + dx, pixels.height + dy) }
        const plan = planDashboardGesture(items, breakpoint, active.id, target, mode === "drag", width)
        return { target, plan }
    }

    function updatePreview(id, { target, plan }, placeholder) {
        const placements = plan ? Object.entries(plan) : [[id, target]]
        const next = {
            valid: !!plan,
            native: !!plan && placements.length === 1 && sameRectangle(plan[id], placeholder),
            placements,
        }
        // Multiple pointer events can resolve to the same grid cells.
        setPreview(previous => previous?.valid === next.valid && previous.native === next.native &&
            previous.placements.length === placements.length &&
            placements.every(([id, rect], index) => previous.placements[index][0] === id &&
                sameRectangle(previous.placements[index][1], rect)) ? previous : next)
    }

    function showPlacement(_layout, source, _moved, placeholder, event) {
        const pointer = event?.changedTouches?.[0] ?? event
        const result = enabled && intendedPlacement(source?.i, pointer)
        if (!result) return
        const active = gesture.current
        active.started = true
        active.pointer = { clientX: pointer.clientX, clientY: pointer.clientY }
        active.placeholder = placeholder
        updatePreview(source.i, result, placeholder)
    }

    function commitPlacement(_layout, source, moved, _placeholder, event) {
        const active = gesture.current
        if (!enabled || !active) return
        const cancelled = event?.type === "touchcancel" || event?.type === "pointercancel"
        const result = !cancelled && intendedPlacement(source?.i, event?.changedTouches?.[0] ?? event)
        const plan = result?.plan
        // A changed draft will resync GridLayout. Reset explicitly when the
        // draft stays at the same rectangle but the library moved the tile.
        clearGesture(!plan || (sameRectangle(plan[source.i], active.original) && !sameRectangle(plan[source.i], moved)))
        if (plan) onChange(breakpoint, plan)
        else if (result) onRejected()
    }

    function handleGripKeys(event, item) {
        if (!enabled || gesture.current?.started || !Object.hasOwn(arrows, event.key)) return
        event.preventDefault()
        const [dx, dy] = arrows[event.key]
        const current = item.layout[breakpoint]
        const target = event.shiftKey ? { ...current, w: current.w + dx, h: current.h + dy }
            : { ...current, x: current.x + dx, y: current.y + dy }
        const plan = planDashboardGesture(items, breakpoint, item.id, target, !event.shiftKey, width)
        if (plan) onChange(breakpoint, plan)
        else onRejected()
    }

    return (
        <>
            <GridLayout
                width={width}
                key={reset}
                className={enabled && preview?.native ? "dashboard-native-preview" : undefined}
                layout={dashboardGridItems(items, breakpoint, enabled)}
                gridConfig={gridConfig}
                compactor={fixedCompactor}
                dragConfig={enabled ? dragEnabled : disabled}
                resizeConfig={enabled ? resizeEnabled : resizeDisabled}
                dropConfig={disabled}
                onDragStart={enabled ? showPlacement : undefined}
                onDrag={enabled ? showPlacement : undefined}
                onDragStop={enabled ? commitPlacement : undefined}
                onResizeStart={enabled ? showPlacement : undefined}
                onResize={enabled ? showPlacement : undefined}
                onResizeStop={enabled ? commitPlacement : undefined}
            >
                {items.map(item => (
                    <div key={item.id} data-container-id={item.id} data-tour-container={item.id} data-tour={`${item.type}-${item.view}`}
                        onPointerDownCapture={event => captureGesture(event, item)}>
                        <DashboardContainer item={item} breakpoint={breakpoint} editing={editing} disabled={working}
                            titleValue={editing ? titleFor(item) : undefined} onRename={value => onRename(item, value)}
                            slot={hasFilterDraft(item.view) ? <ListingSlot id={item.id} part="body" register={registerSlot} /> : undefined}
                            headerSlot={hasFilterDraft(item.view) ? <ListingSlot id={item.id} part="header" register={registerSlot} /> : undefined}
                            grip={{ onKeyDown: event => handleGripKeys(event, item) }}
                            onSettings={event => onSettings(item, event)} onRemove={event => onRemove(item, event)} />
                    </div>
                ))}
            </GridLayout>
            {enabled && preview && !preview.native && (
                <div className="dashboard-placement-layer" aria-hidden="true">
                    {preview.placements.map(([id, rectangle], index) => (
                        <div key={id} data-placement-preview={preview.valid ? (index ? "swap-partner" : "valid") : "invalid"}
                            data-placement-id={id} style={placementStyle(rectangle, geometry, !preview.valid)} />
                    ))}
                </div>
            )}
        </>
    )
}

export function DashboardGrid({ width, breakpoint, containerRef, hasItems, listingDrafts, ...props }) {
    const [slots, setSlots] = useState({ body: {}, header: {} })
    const registerSlot = useCallback((part, id, node) => setSlots(previous => {
        const current = previous[part]
        if (node) return current[id] === node ? previous : { ...previous, [part]: { ...current, [id]: node } }
        if (!current[id]) return previous
        const next = { ...current }
        delete next[id]
        return { ...previous, [part]: next }
    }), [])
    return (
        <div ref={containerRef} className="relative" data-dashboard-grid={hasItems || undefined} data-breakpoint={breakpoint} data-editing={props.editing || undefined}>
            {width > 0 && props.items.length > 0 && (
                <EditingGrid key={breakpoint} {...props} width={width} breakpoint={breakpoint} registerSlot={registerSlot} />
            )}
            {props.items.filter(item => hasFilterDraft(item.view)).map(item => {
                const Listing = listingViews[item.view]
                return (
                    <Suspense key={item.id} fallback={null}>
                        <Listing item={item} slot={slots.body[item.id]} headerSlot={slots.header[item.id]}
                            listingDrafts={listingDrafts} working={props.working}
                            breakpoint={item.view === "calendar" ? breakpoint : undefined} />
                    </Suspense>
                )
            })}
        </div>
    )
}

const rectangleFields = { x: "dashboard:column", y: "dashboard:row", w: "dashboard:width", h: "dashboard:height" }

export function UnplacedDashboardTile({ item, editing, disabled, onPlace, onRemove, titleValue, onRename }) {
    const { t } = useTranslation()
    const [error, setError] = useState("")
    return (
        <article className="grid gap-2 rounded-lg border bg-card p-3 text-sm">
            {editing && hasFilterDraft(item.view)
                ? <ContainerTitleInput title={item.title} value={titleValue} onChange={onRename} disabled={disabled} />
                : <h2 className="font-semibold">{item.title}</h2>}
            {editing && (
                <form className="grid gap-2" onSubmit={event => {
                    event.preventDefault()
                    const fields = new FormData(event.currentTarget)
                    const rectangle = Object.fromEntries(Object.keys(rectangleFields).map(field => [field, Number(fields.get(field))]))
                    if (!onPlace(rectangle)) setError(t("dashboard:invalidPlacement"))
                }}>
                    <div className="flex flex-wrap gap-2">
                        {Object.entries(rectangleFields).map(([field, label]) => (
                            <label key={field} className="grid gap-1">
                                {t(label)}
                                <Input type="number" name={field} min={field === "x" || field === "y" ? 0 : 1}
                                    step={1} required disabled={disabled} className="w-24" />
                            </label>
                        ))}
                    </div>
                    <div className="flex flex-wrap gap-2">
                        <Button type="submit" size="sm" disabled={disabled}>{t("dashboard:placeContainer")}</Button>
                        <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={() => {
                            if (!onPlace()) setError(t("dashboard:noPlacement"))
                        }}>{t("dashboard:findSpace")}</Button>
                        <Button type="button" size="sm" variant="destructive" disabled={disabled} onClick={onRemove}>
                            {t("dashboard:remove")} {item.title}
                        </Button>
                    </div>
                    {error && <p role="alert">{error}</p>}
                </form>
            )}
        </article>
    )
}
