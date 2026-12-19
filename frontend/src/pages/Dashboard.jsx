import { useTranslation } from "react-i18next"
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react"
import { useBeforeUnload, useBlocker, useOutletContext } from "react-router-dom"
import { useContainerWidth } from "react-grid-layout"
import { LayoutDashboard, Pencil, Plus } from "lucide-react"
import { ContainerSettingsDialog, CreateContainerDialog, RemoveContainerDialog } from "@/components/dashboard/ContainerDialogs"
import { DashboardGrid, UnplacedDashboardTile } from "@/components/dashboard/DashboardGrid"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Spinner } from "@/components/ui/spinner"
import { useUser } from "@/context/AuthContext"
import { useContainers } from "@/hooks/useContainers"
import { useDashboardEditor } from "@/hooks/useDashboardEditor"
import { useDashboardListingDrafts } from "@/hooks/useDashboardListingDrafts"
import { InvalidDashboardLayout, MAX_CONTAINERS_PER_USER, planDashboardGesture, recoveryPlacement } from "@/lib/dashboardLayout"

function DashboardConfirmation({ title, description, onClose, action, onConfirm }) {
    const { t } = useTranslation()
    return (
        <Dialog open onOpenChange={open => { if (!open) onClose() }}>
            <DialogContent showCloseButton={false}>
                <DialogHeader>
                    <DialogTitle>{title}</DialogTitle>
                    <DialogDescription>{description}</DialogDescription>
                </DialogHeader>
                <DialogFooter>
                    <Button type="button" variant="outline" onClick={onClose}>{t("dashboard:stay")}</Button>
                    {onConfirm && <Button type="button" variant="destructive" onClick={onConfirm}>{action}</Button>}
                </DialogFooter>
            </DialogContent>
        </Dialog>
    )
}

function Home() {
    const { t } = useTranslation()
    const { session } = useUser()
    const { data, error, isError, isFetching, isPending, refetch } = useContainers()
    const unauthorized = error instanceof Response && error.status === 401
    const grid = useContainerWidth({ measureBeforeMount: true })
    const width = grid.mounted ? grid.width : 0
    const editor = useDashboardEditor(session, unauthorized ? undefined : data, width)
    const listingDrafts = useDashboardListingDrafts(session, unauthorized ? [] : data?.items ?? [], editor.settings)
    const savedById = new Map(data?.items.map(item => [item.id, item]))
    // Item deletion can refresh the server snapshot while a local layout draft is open.
    const items = unauthorized ? undefined : editor.items
    const visible = (editor.preview?.items ?? []).map(item => item.view === "single" && savedById.has(item.id)
        ? { ...item, item_id: savedById.get(item.id).item_id } : item)
    const [dialog, setDialog] = useState(null)
    const [settingsDirty, setSettingsDirty] = useState(false)
    const [cancelReview, setCancelReview] = useState(false)
    const pencilButton = useRef(null)
    const addButton = useRef(null)
    const cancelButton = useRef(null)
    const focusEditingControl = useRef(false)
    const revealedContainer = useRef(null)
    const dock = useCallback(node => {
        const area = node?.closest("[data-dashboard-scroll]")
        if (!node || !area) return
        // Reserve room for the dock below the grid and when scrolling to focused controls.
        const measure = () => {
            const height = `${node.offsetHeight}px`
            area.style.setProperty("--dashboard-dock-height", height)
            // Toasts are portaled outside the Dashboard. On narrow screens
            // this clearance keeps their hit targets above the floating buttons.
            document.documentElement.style.setProperty("--dashboard-toast-clearance", height)
        }
        measure()
        const observer = new ResizeObserver(measure)
        observer.observe(node)
        return () => {
            observer.disconnect()
            area.style.removeProperty("--dashboard-dock-height")
            document.documentElement.style.removeProperty("--dashboard-toast-clearance")
        }
    }, [])

    useEffect(() => {
        const id = editor.addedContainerId
        if (dialog || !id || revealedContainer.current === id) return
        // Wait for the wizard to close and the confirmed tile to be laid out.
        const frame = requestAnimationFrame(() => {
            const gridNode = grid.containerRef.current
            const area = gridNode?.closest("[data-dashboard-scroll]")
            const tile = gridNode?.querySelector(`[data-container-id="${CSS.escape(id)}"]`)
            if (!area || !tile) return
            revealedContainer.current = id
            const bounds = area.getBoundingClientRect()
            const tileBounds = tile.getBoundingClientRect()
            const dockBounds = area.querySelector(".dashboard-dock")?.getBoundingClientRect()
            const overlapsDock = dockBounds && tileBounds.left < dockBounds.right && tileBounds.right > dockBounds.left
            const bottom = overlapsDock ? Math.min(bounds.bottom, dockBounds.top) : bounds.bottom
            if (tileBounds.bottom <= bottom) return
            // Keep the header in view when the tile is taller than the available space.
            const distance = Math.min(tileBounds.bottom - bottom, tileBounds.top - bounds.top)
            if (distance <= 0) return
            area.scrollTo({
                top: area.scrollTop + Math.ceil(distance),
                behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
            })
        })
        return () => cancelAnimationFrame(frame)
    }, [dialog, editor.addedContainerId, grid.containerRef])

    useLayoutEffect(() => {
        if (focusEditingControl.current) {
            const target = editor.editing
                ? (addButton.current?.disabled ? cancelButton.current : addButton.current)
                : pencilButton.current
            target?.focus({ preventScroll: true })
            focusEditingControl.current = false
        }
    }, [editor.editing])
    const registerLogoutGuard = useOutletContext()
    const shouldWarn = editor.dirty || settingsDirty || listingDrafts.dirty
    const blocker = useBlocker(({ currentLocation, nextLocation }) =>
        !session.signal.aborted && (shouldWarn || editor.working) && currentLocation.pathname !== nextLocation.pathname)
    useBeforeUnload(event => {
        if (session.signal.aborted || (!shouldWarn && !editor.working)) return
        event.preventDefault()
        event.returnValue = true
    })
    useLayoutEffect(() => registerLogoutGuard(() =>
        !editor.working && (!shouldWarn || window.confirm(t("dashboard:discardLogout")))
    ), [registerLogoutGuard, shouldWarn, editor.working, t])

    function openDialog(kind, item, event) {
        setDialog({ kind, item, trigger: event.currentTarget })
    }

    function closeDialog() {
        setDialog(null)
        setSettingsDirty(false)
    }

    function addContainer(choice) {
        const gridNode = grid.containerRef.current
        const scrollArea = gridNode?.closest("[data-dashboard-scroll]")
        // The empty state pushes the zero-height grid down until the first tile is added.
        if (!items?.length || !scrollArea) return editor.add(choice)
        // Measure at submission so scrolling and resizing while editing are reflected in placement.
        const origin = gridNode.getBoundingClientRect().top
        const { top, bottom } = scrollArea.getBoundingClientRect()
        return editor.add(choice, { breakpoint: editor.breakpoint, top: top - origin, bottom: bottom - origin })
    }

    function beginEditing() {
        focusEditingControl.current = true
        editor.start()
    }

    function returnFocus(event) {
        return event.trigger.isConnected && !event.trigger.disabled ? event.trigger
            : [addButton.current, cancelButton.current, pencilButton.current].find(button => button && !button.disabled)
    }

    function cancelLayout() {
        if (editor.partial || editor.pending) setCancelReview(true)
        else {
            focusEditingControl.current = true
            editor.cancel()
        }
    }

    function placeUnplaced(item, rectangle) {
        const next = recoveryPlacement(item, visible, editor.breakpoint, width, rectangle)
        if (!next) return false
        editor.move(editor.breakpoint, { [item.id]: next })
        return true
    }

    const frozen = editor.working || !!editor.pending
    const unplaced = items ? editor.preview?.unplaced ?? [] : []
    const needsRepair = items && (unplaced.length > 0 || Object.keys(editor.preview?.repairs ?? {}).length > 0)
    const atCapacity = (items?.length ?? 0) >= MAX_CONTAINERS_PER_USER

    return (
        <section aria-label={t("dashboard:dashboard")} data-tour="dashboard" data-dashboard-scroll className="dashboard-scroll">
            <div className="dashboard-scroll-content">
                {/* Let status messages fill the available space while the empty grid still measures its width. */}
                <div className={items?.length ? "dashboard-scroll-body" : "dashboard-scroll-body flex flex-col"}>
                    {isError && (
                        <div className={items?.length ? "mb-3" : "flex flex-1 items-center justify-center px-4"}>
                            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-card p-3">
                                <p role="alert" className="text-sm">
                                    {error instanceof InvalidDashboardLayout
                                        ? t("dashboard:invalidSavedLayout")
                                        : t("dashboard:loadDashboardFailed")}
                                </p>
                                <Button type="button" variant="outline" size="sm" onClick={() => refetch()} disabled={isFetching}>
                                    {t("shared:retry")}
                                </Button>
                            </div>
                        </div>
                    )}
                    {isPending && (
                        <div className="flex min-h-full items-center justify-center">
                            <Spinner aria-label={t("dashboard:loadingDashboard")} />
                        </div>
                    )}
                    {items?.length === 0 && !isError && (
                        <div className="grid flex-1 place-content-center justify-items-center gap-2 px-4 text-center">
                            <span className="mb-1 rounded-xl border bg-card p-3">
                                <LayoutDashboard aria-hidden="true" className="size-6 text-muted-foreground" />
                            </span>
                            <h2 className="text-lg font-semibold">{t("dashboard:firstContainer")}</h2>
                            <p className="text-sm text-muted-foreground">{t("dashboard:emptyDashboardHint")}</p>
                        </div>
                    )}
                    {editor.conflicts.length > 0 && (
                        <div id="dashboard-conflicts" tabIndex={-1} aria-label={t("dashboard:layoutConflicts")}
                            className="mb-3 grid gap-2 rounded-lg border bg-card p-3 text-sm">
                            {editor.conflicts.map(({ point, id, title, reason, rectangle, missing }) => {
                                const plan = point === editor.breakpoint && width && planDashboardGesture(visible, point, id, rectangle, false, width)
                                return (
                                    <div key={`${point}:${id}`} className="flex flex-wrap items-center gap-2">
                                        <p className="flex-1"><strong>{title}</strong> ({point}) · {reason}</p>
                                        <Button type="button" size="sm" variant="outline" disabled={frozen}
                                            onClick={() => editor.dismiss(point, id)}>{missing ? t("dashboard:dismiss") : t("dashboard:useSavedPosition")}</Button>
                                        {plan && <Button type="button" size="sm" variant="outline" disabled={frozen}
                                            onClick={() => editor.move(point, plan)}>{t("dashboard:useDraftPosition")}</Button>}
                                    </div>
                                )
                            })}
                        </div>
                    )}
                    {needsRepair && (
                        <p role="status" data-dashboard-repair className="mb-3 rounded-lg border bg-card p-3 text-sm">
                            {t("dashboard:layoutNeedsAdjustment", { breakpoint: t(`dashboard:breakpoint_${editor.breakpoint}`) })}
                            {unplaced.length > 0 && (
                                <> <a href="#dashboard-unplaced" className="font-medium underline">{t("dashboard:newPositionNeeded")}</a></>
                            )}
                            {editor.editing ? " Select Save to keep the adjustments."
                                : " Review the layout in Edit dashboard and select Save to keep the changes."}
                        </p>
                    )}
                    <DashboardGrid items={items ? visible : []} hasItems={!!items?.length} width={width} breakpoint={editor.breakpoint}
                        containerRef={grid.containerRef} editing={editor.editing} working={frozen} listingDrafts={listingDrafts}
                        titleFor={editor.titleFor} onRename={editor.changeTitle}
                        onChange={editor.move} onRejected={editor.rejectPlacement}
                        onSettings={(item, event) => openDialog("settings", item, event)}
                        onRemove={(item, event) => openDialog("remove", item, event)} />
                    {unplaced.length > 0 && (
                        <section id="dashboard-unplaced" aria-label={t("dashboard:unplacedContainers")} tabIndex={-1}
                            className="my-3 grid scroll-mt-24 gap-2">
                            {unplaced.map(item => (
                                <UnplacedDashboardTile key={`${editor.breakpoint}:${item.id}`} item={item}
                                    editing={editor.editing} disabled={frozen}
                                    titleValue={editor.titleFor(item)} onRename={value => editor.changeTitle(item, value)}
                                    onPlace={rectangle => placeUnplaced(item, rectangle)}
                                    onRemove={event => openDialog("remove", item, event)} />
                            ))}
                        </section>
                    )}
                </div>
                {items && (
                    <div className="dashboard-dock" ref={dock}>
                        {(editor.pending?.message || editor.conflicts.length > 0) && (
                            <div data-dashboard-recovery className="grid gap-2 rounded-md border bg-card p-2 text-sm">
                                {editor.pending?.message && <p role="status">{editor.pending.message}</p>}
                                {editor.pending?.message && (
                                    <div className="flex flex-wrap gap-2">
                                        <Button type="button" size="sm" variant="outline" onClick={editor.review} disabled={editor.working}>
                                            {editor.pending.kind === "layout" ? t("dashboard:checkSavedLayout")
                                                : editor.pending.kind === "title" ? t("dashboard:checkSavedTitle") : t("dashboard:checkSavedDashboard")}
                                        </Button>
                                        {editor.pending.reviewed && (
                                            <Button type="button" size="sm" variant="outline" onClick={editor.acknowledgeReview} disabled={editor.working}>
                                                {t("dashboard:continueAfterReview")}
                                            </Button>
                                        )}
                                    </div>
                                )}
                                {editor.conflicts.length > 0 && <a className="underline" href="#dashboard-conflicts">{t("dashboard:reviewConflicts")}</a>}
                            </div>
                        )}
                        {editor.invalidTitle && (
                            <p role="status" className="rounded-md border bg-card px-2 py-1 text-sm text-destructive">
                                {t("dashboard:titleRequired")}
                            </p>
                        )}
                        <div role="group" aria-label={t("dashboard:editControls")}
                            title={editor.editing && atCapacity ? t("dashboard:containerLimit") : undefined}
                            className="flex w-fit max-w-full flex-wrap justify-start gap-1.5">
                            {editor.editing && atCapacity && (
                                <span id="dashboard-capacity" className="sr-only">{t("dashboard:containerLimit")}</span>
                            )}
                            {editor.editing ? (
                                <>
                                    <Button type="button" size="sm" variant="overlay" ref={addButton} data-tour="dashboard-add"
                                        aria-describedby={atCapacity ? "dashboard-capacity" : undefined}
                                        onClick={event => openDialog("add", null, event)} disabled={frozen || atCapacity || !width}>
                                        <Plus aria-hidden="true" /> {t("dashboard:addContainer")}
                                    </Button>
                                    <Button type="button" size="sm" variant="overlay" ref={cancelButton}
                                        onClick={cancelLayout} disabled={editor.working}>{t("shared:cancel")}</Button>
                                    <Button type="button" size="sm" variant="overlay-primary" data-tour="dashboard-save" onClick={() => {
                                        focusEditingControl.current = true
                                        editor.save()
                                    }}
                                        disabled={frozen || editor.invalidTitle || !!editor.conflicts.length || !width || !!unplaced.length}>
                                        {editor.working ? t("dashboard:working")  : t("shared:save")}
                                    </Button>
                                </>
                            ) : (
                                <Button type="button" variant="overlay-primary" size="icon-lg" ref={pencilButton} data-tour="dashboard-edit"
                                    aria-label={t("dashboard:editDashboard")} title={t("dashboard:editDashboard")} onClick={beginEditing}
                                    disabled={editor.working || !!dialog}>
                                    <Pencil aria-hidden="true" />
                                </Button>
                            )}
                        </div>
                    </div>
                )}
            </div>
            {dialog?.kind === "add" && (
                <CreateContainerDialog working={editor.working} onClose={closeDialog} onAdd={addContainer}
                    trigger={() => returnFocus(dialog)} />
            )}
            {dialog?.kind === "remove" && (
                <RemoveContainerDialog item={dialog.item} working={editor.working} onClose={closeDialog} onRemove={editor.remove}
                    trigger={() => returnFocus(dialog)} />
            )}
            {dialog?.kind === "settings" && (
                <ContainerSettingsDialog item={dialog.item} working={editor.working} onClose={closeDialog}
                    onSave={editor.settings} onDirty={setSettingsDirty}
                    trigger={() => returnFocus(dialog)} />
            )}
            {cancelReview && (
                <DashboardConfirmation title={t("dashboard:discardDraft")}
                    description={t("dashboard:discardSavedHint")}
                    action={t("dashboard:discardAction")} onClose={() => setCancelReview(false)} onConfirm={() => {
                        focusEditingControl.current = true
                        editor.cancel()
                        setCancelReview(false)
                    }} />
            )}
            {blocker.state === "blocked" && (
                <DashboardConfirmation title={editor.working ? t("dashboard:updateInProgress") : t("dashboard:confirmLeave")}
                    description={editor.working ? t("dashboard:waitCurrent")
                        : t("dashboard:leaveDraftLost")}
                    action={t("dashboard:leaveAction")} onClose={blocker.reset} onConfirm={editor.working ? undefined : blocker.proceed} />
            )}
        </section>
    )
}

export { Home }
