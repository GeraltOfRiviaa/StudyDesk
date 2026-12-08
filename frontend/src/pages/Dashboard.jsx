import { useLayoutEffect, useRef, useState } from "react"
import { useBeforeUnload, useBlocker, useOutletContext } from "react-router-dom"
import { LayoutDashboard, Pencil, Plus } from "lucide-react"
import { ContainerSettingsDialog, CreateContainerDialog, RemoveContainerDialog } from "@/components/dashboard/ContainerDialogs"
import { DashboardGrid } from "@/components/dashboard/DashboardGrid"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Spinner } from "@/components/ui/spinner"
import { useUser } from "@/context/AuthContext"
import { useContainers } from "@/hooks/useContainers"
import { useDashboardEditor } from "@/hooks/useDashboardEditor"
import { useDashboardListingDrafts } from "@/hooks/useDashboardListingDrafts"
import { hasFilterDraft } from "@/lib/dashboardSettings"
import { InvalidDashboardLayout, MAX_CONTAINERS_PER_USER, planDashboardGesture } from "@/lib/dashboardLayout"

function DashboardConfirmation({ title, description, onClose, action, onConfirm }) {
    return (
        <Dialog open onOpenChange={open => { if (!open) onClose() }}>
            <DialogContent showCloseButton={false}>
                <DialogHeader>
                    <DialogTitle>{title}</DialogTitle>
                    <DialogDescription>{description}</DialogDescription>
                </DialogHeader>
                <DialogFooter>
                    <Button type="button" variant="outline" onClick={onClose}>Stay</Button>
                    {onConfirm && <Button type="button" variant="destructive" onClick={onConfirm}>{action}</Button>}
                </DialogFooter>
            </DialogContent>
        </Dialog>
    )
}

function Home() {
    const { session } = useUser()
    const { data, error, isError, isFetching, isPending, refetch } = useContainers()
    const unauthorized = error instanceof Response && error.status === 401
    const editor = useDashboardEditor(session, unauthorized ? undefined : data)
    const listingDrafts = useDashboardListingDrafts(session, unauthorized ? [] : data?.items ?? [], editor.settings)
    const savedById = new Map(data?.items.map(item => [item.id, item]))
    // Item deletion can refresh the server snapshot while a local layout draft is open.
    const items = unauthorized ? undefined : editor.items?.map(item => item.view === "single" && savedById.has(item.id)
        ? { ...item, item_id: savedById.get(item.id).item_id } : item)
    const [dialog, setDialog] = useState(null)
    const [settingsDirty, setSettingsDirty] = useState(false)
    const [cancelReview, setCancelReview] = useState(false)
    const [gestureMessage, setGestureMessage] = useState("")
    const toolbarButton = useRef(null)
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
        !editor.working && (!shouldWarn || window.confirm("Discard your unsaved changes and log out?"))
    ), [registerLogoutGuard, shouldWarn, editor.working])

    function openDialog(kind, item, event) {
        setDialog({ kind, item, trigger: event.currentTarget })
    }

    function closeDialog() {
        setDialog(null)
        setSettingsDirty(false)
    }

    function cancelLayout() {
        if (editor.partial || editor.pending) setCancelReview(true)
        else editor.cancel()
        setGestureMessage("")
    }

    function move(point, rectangles) {
        editor.move(point, rectangles)
        setGestureMessage("")
    }

    const frozen = editor.working || !!editor.pending
    const atCapacity = (items?.length ?? 0) >= MAX_CONTAINERS_PER_USER

    return (
        <section aria-label="Dashboard" data-dashboard-scroll className="h-full overflow-auto [scrollbar-gutter:stable]">
            {items && (
                <div className="sticky top-0 z-10 mb-3 bg-background pb-2">
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-card px-3 py-2">
                        <h1 className="font-semibold">Dashboard</h1>
                        <div className="flex flex-wrap gap-2">
                            {editor.editing ? (
                                <>
                                    <Button type="button" variant="outline" ref={toolbarButton}
                                        onClick={event => openDialog("add", null, event)} disabled={frozen || atCapacity}>
                                        <Plus aria-hidden="true" /> Add container
                                    </Button>
                                    <Button type="button" variant="outline" onClick={cancelLayout} disabled={editor.working}>Cancel</Button>
                                    <Button type="button" onClick={editor.save} disabled={frozen || !!editor.conflicts.length}>
                                        {editor.working ? "Working…" : "Save"}
                                    </Button>
                                </>
                            ) : (
                                <Button type="button" variant="outline" ref={toolbarButton} onClick={editor.start}
                                    disabled={editor.working || !!dialog}>
                                    <Pencil aria-hidden="true" /> Edit dashboard
                                </Button>
                            )}
                        </div>
                        {editor.editing && (
                            <p className="basis-full text-xs text-muted-foreground">
                                Adding and removing containers takes effect immediately. Save applies layout changes.
                                {atCapacity && " Your Dashboard has reached its 30-container limit."}
                            </p>
                        )}
                    </div>
                </div>
            )}
            {isError && (
                <div className="mb-3 flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-card p-3">
                    <p role="alert" className="text-sm">
                        {error instanceof InvalidDashboardLayout
                            ? "The saved Dashboard layout could not be displayed."
                            : "Could not load the Dashboard."}
                    </p>
                    <Button type="button" variant="outline" size="sm" onClick={() => refetch()} disabled={isFetching}>
                        Retry
                    </Button>
                </div>
            )}
            {isPending && (
                <div className="flex min-h-full items-center justify-center">
                    <Spinner aria-label="Loading Dashboard" />
                </div>
            )}
            {items?.length === 0 && !isError && (
                <div className="grid min-h-3/4 place-content-center justify-items-center gap-2 px-4 text-center">
                    <span className="mb-1 rounded-xl border bg-card p-3">
                        <LayoutDashboard aria-hidden="true" className="size-6 text-muted-foreground" />
                    </span>
                    <h2 className="text-lg font-semibold">Add your first container</h2>
                    <p className="text-sm text-muted-foreground">Keep the items you use most on your Dashboard.</p>
                </div>
            )}
            {(editor.notice || gestureMessage || editor.pending || !!editor.conflicts.length) && (
                <div className="mb-3 grid gap-2 rounded-lg border bg-card p-3 text-sm">
                    {(editor.notice || gestureMessage) && <p role="status">{gestureMessage || editor.notice}</p>}
                    {editor.pending && (
                        <div className="flex flex-wrap gap-2">
                            <Button type="button" variant="outline" onClick={editor.review} disabled={editor.working}>
                                {editor.pending.kind === "layout" ? "Check saved layout" : "Check saved Dashboard"}
                            </Button>
                            {editor.pending.reviewed && (
                                <Button type="button" variant="outline" onClick={editor.acknowledgeReview} disabled={editor.working}>
                                    Continue after review
                                </Button>
                            )}
                        </div>
                    )}
                    {editor.conflicts.map(({ point, id, title, reason, rectangle, missing }) => {
                        const plan = items && planDashboardGesture(items, point, id, rectangle, false)
                        return (
                            <div key={`${point}:${id}`} className="flex flex-wrap items-center gap-2">
                                <p className="flex-1"><strong>{title}</strong> ({point}) · {reason}</p>
                                <Button type="button" size="sm" variant="outline" disabled={frozen}
                                    onClick={() => editor.dismiss(point, id)}>{missing ? "Dismiss" : "Use saved position"}</Button>
                                {plan && <Button type="button" size="sm" variant="outline" disabled={frozen}
                                    onClick={() => move(point, plan)}>Use draft position</Button>}
                            </div>
                        )
                    })}
                </div>
            )}
            {!!items?.length && (
                <DashboardGrid items={items} editing={editor.editing} working={frozen} listingDrafts={listingDrafts}
                    onChange={move} onRejected={() => setGestureMessage("That position is unavailable.")}
                    onSettings={(item, event) => openDialog("settings", item, event)}
                    onRemove={(item, event) => openDialog("remove", item, event)} />
            )}
            {dialog?.kind === "add" && (
                <CreateContainerDialog working={editor.working} onClose={closeDialog} onAdd={editor.add}
                    trigger={() => dialog.trigger.isConnected ? dialog.trigger : toolbarButton.current} />
            )}
            {dialog?.kind === "remove" && (
                <RemoveContainerDialog item={dialog.item} working={editor.working} onClose={closeDialog} onRemove={editor.remove}
                    trigger={() => dialog.trigger.isConnected ? dialog.trigger : toolbarButton.current} />
            )}
            {dialog?.kind === "settings" && (
                <ContainerSettingsDialog item={dialog.item} working={editor.working} onClose={closeDialog}
                    onSave={editor.settings} onDirty={setSettingsDirty}
                    listingDrafts={hasFilterDraft(dialog.item.view) ? listingDrafts : undefined}
                    trigger={() => dialog.trigger.isConnected ? dialog.trigger : toolbarButton.current} />
            )}
            {cancelReview && (
                <DashboardConfirmation title="Discard remaining layout changes?"
                    description="Changes already saved, including any parts of an interrupted save, will stay on the Dashboard."
                    action="Discard draft" onClose={() => setCancelReview(false)} onConfirm={() => {
                        editor.cancel()
                        setCancelReview(false)
                    }} />
            )}
            {blocker.state === "blocked" && (
                <DashboardConfirmation title={editor.working ? "Dashboard update in progress" : "Leave the Dashboard?"}
                    description={editor.working ? "Wait for the current operation to finish before leaving."
                        : "Your unsaved changes will be discarded. Saved changes will stay on the Dashboard."}
                    action="Leave Dashboard" onClose={blocker.reset} onConfirm={editor.working ? undefined : blocker.proceed} />
            )}
        </section>
    )
}

export { Home }
