import { useTranslation } from "react-i18next"
import { useLayoutEffect, useMemo, useRef, useState } from "react"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import {
    containerFailure, createContainer, deleteContainer, fetchContainer, fetchContainers, patchContainer, saveContainerLayouts,
} from "@/api/containersApi"
import { findUnavailableTags } from "@/api/tagLookup"
import { containersKey } from "@/hooks/useContainers"
import { reportTourAction } from "@/onboarding/tourActions"
import {
    changeDraft, dashboardDraft, dismissLayoutConflict, draftConflicts, draftItems, layoutBatch, rebaseDashboardDraft,
} from "@/lib/dashboardDraft"
import {
    DASHBOARD_COLUMNS, DEFAULT_GRID_WIDTH, MAX_CONTAINERS_PER_USER, dashboardBreakpoint,
    initialDashboardLayout, previewDashboardLayout, sameRectangle,
} from "@/lib/dashboardLayout"
import {
    containerSettings, hasFilterDraft, MAX_CONTAINER_TEXT, settingsConflict, settingsMatch, settingsPatch, withoutUnavailableTags,
} from "@/lib/dashboardSettings"
import { toast } from "@/lib/toast"

function savedBatch(snapshot, batch) {
    return batch.items.every(({ id, layout }) => Object.entries(layout).every(([point, rectangle]) =>
        sameRectangle(snapshot.items.find(item => item.id === id)?.layout[point], rectangle)))
}

function interrupted(detail) {
    if (detail?.code !== "layout_interrupted") return undefined
    return { confirmed: Array.isArray(detail.confirmed) ? detail.confirmed : [], uncertain: detail.uncertain }
}

function savedContainer(result, id) {
    if (!result || (id ? result.id !== id : !/^[a-f0-9]{24}$/.test(result.id)) ||
        typeof result.title !== "string") throw new Error("Invalid container response")
    return result
}

export function useDashboardEditor(session, snapshot, width) {
    const { t } = useTranslation()
    const [draft, setDraft] = useState(null)
    const [titles, setTitles] = useState({})
    const [pending, setPending] = useState(null)
    const [addedContainerId, setAddedContainerId] = useState(null)
    const [partial, setPartial] = useState(false)
    const [working, setWorking] = useState(false)
    const locked = useRef(false)
    const activeNotifications = useRef(new Set())
    const lifetime = useRef(null)
    const measuredWidths = useRef({})
    const reviewedWidths = useRef({})
    const activeBreakpoint = useRef(null)
    const breakpoint = dashboardBreakpoint(width)
    const editing = !!draft

    // Inactive breakpoints use the width the user actually saw during this edit.
    useLayoutEffect(() => {
        if (!width) return
        activeBreakpoint.current = breakpoint
        measuredWidths.current[breakpoint] = width
        if (editing) reviewedWidths.current[breakpoint] = width
    }, [width, breakpoint, editing])
    const queryClient = useQueryClient()
    const queryKey = containersKey(session)
    const mutation = useMutation({
        mutationKey: [...queryKey, "write"], retry: false, networkMode: "always",
        mutationFn: request => {
            session.signal.throwIfAborted()
            return request(session.signal)
        },
    })

    useLayoutEffect(() => {
        const controller = new AbortController()
        lifetime.current = controller.signal
        return () => controller.abort()
    }, [])

    const items = useMemo(() => draft ? draftItems(draft) : snapshot?.items, [draft, snapshot])
    const preview = useMemo(() => width && items
        ? previewDashboardLayout(items, breakpoint, width, draft?.changes[breakpoint])
        : null, [breakpoint, draft, items, width])
    const batch = draft && layoutBatch(draft)
    const conflicts = draft ? draftConflicts(draft) : []
    const titleChanges = (draft?.base.items ?? []).filter(item =>
        titles[item.id] && titles[item.id].value !== titles[item.id].base)
    const invalidTitle = titleChanges.some(item => {
        const title = titles[item.id].value.trim()
        return !title || title.length > MAX_CONTAINER_TEXT
    })
    const dirty = Boolean(batch?.items.length || conflicts.length || pending || titleChanges.length)

    function live(signal = lifetime.current) {
        return !session.signal.aborted && signal && !signal.aborted
    }

    function notify(title, type, description) {
        const active = activeNotifications.current
        const key = JSON.stringify([title, type, description])
        if (active.has(key)) return
        // Repeated blocked input or retries can produce the same message before it closes.
        active.add(key)
        toast.add({ title, type, description, onClose: () => active.delete(key) })
    }

    async function run(task) {
        const pageSignal = lifetime.current
        if (locked.current || !live(pageSignal)) return
        locked.current = true
        setWorking(true)
        const signal = AbortSignal.any([pageSignal, session.signal])
        try {
            return await task(signal)
        } catch {
            if (!signal.aborted) notify(t("dashboard:operationFailed"), "error")
        } finally {
            locked.current = false
            if (!signal.aborted) setWorking(false)
        }
    }

    async function publish(update, signal) {
        await queryClient.cancelQueries({ queryKey, exact: true })
        signal.throwIfAborted()
        queryClient.setQueryData(queryKey, update)
    }

    async function readSnapshot(signal) {
        const latest = await fetchContainers({ signal })
        await publish(latest, signal)
        return latest
    }

    function closeEditor() {
        reviewedWidths.current = {}
        setDraft(null)
        setTitles({})
        setPending(null)
        setPartial(false)
    }

    function finishLayout(withTitles = false) {
        closeEditor()
        reportTourAction("layout-saved")
        notify(withTitles ? t("dashboard:dashboardSaved") : t("dashboard:layoutSaved"), "success")
    }

    function changeTitle(item, value) {
        if (!draft || locked.current || pending) return
        setTitles(previous => ({
            ...previous,
            [item.id]: { base: previous[item.id]?.base ?? item.title, value },
        }))
    }

    function forgetTitle(id) {
        setTitles(previous => {
            const next = { ...previous }
            delete next[id]
            return next
        })
    }

    function previewAt(point, pointWidth) {
        return point === breakpoint && pointWidth === width && preview ? preview
            : previewDashboardLayout(items, point, pointWidth, draft?.changes[point])
    }

    function reviewedDraft() {
        let submitted = draft
        for (const point of Object.keys(DASHBOARD_COLUMNS)) {
            const pointWidth = reviewedWidths.current[point]
            if (!pointWidth) {
                if (Object.keys(draft.changes[point] ?? {}).length) return { revisit: point }
                continue
            }
            const result = previewAt(point, pointWidth)
            if (result.unplaced.length) return { unplaced: point }
            submitted = changeDraft(submitted, point, result.repairs)
        }
        return { submitted }
    }

    function rebaseReviewed(previous, latest, submitted, interruption, removedId) {
        const rebased = rebaseDashboardDraft(submitted, latest, interruption, removedId)
        for (const point of Object.keys(DASHBOARD_COLUMNS)) {
            // Generated repairs are recomputed from the readback. The submitted
            // batch is still used during rebase to recognize both sides of a swap.
            for (const id of Object.keys(submitted.changes[point] ?? {})) {
                if (previous.changes[point]?.[id] || previous.conflicts[point]?.[id]) continue
                delete rebased.changes[point][id]
                delete rebased.conflicts[point][id]
            }
        }
        return rebased
    }

    function requireReviewForInactiveChanges(latest, uncertainPoints = {}) {
        for (const point of Object.keys(reviewedWidths.current)) {
            if (point !== activeBreakpoint.current &&
                (uncertainPoints[point] || latest.layout_versions[point] !== draft.base.layout_versions[point])) {
                delete reviewedWidths.current[point]
            }
        }
    }

    function rebaseMembership(latest, removedId) {
        let submitted = draft
        for (const [point, pointWidth] of Object.entries(reviewedWidths.current)) {
            submitted = changeDraft(submitted, point, previewAt(point, pointWidth).repairs)
        }
        setDraft(rebaseReviewed(draft, latest, submitted, undefined, removedId))
        if (removedId) forgetTitle(removedId)
    }

    async function reviewLayout(recovery, signal) {
        setPending(recovery)
        if (recovery.mayHaveWritten) setPartial(true)
        try {
            const latest = await readSnapshot(signal)
            if (savedBatch(latest, recovery.batch)) {
                finishLayout(recovery.withTitles)
                return
            }
            requireReviewForInactiveChanges(latest, recovery.mayHaveWritten ? recovery.batch.expected_versions : {})
            setDraft(rebaseReviewed(draft, latest, recovery.submitted, recovery.interruption))
            setPending(null)
            if (recovery.mayHaveWritten) {
                notify(t("dashboard:saveInterrupted"), "warning", t("dashboard:reviewRemainingLayout"))
            } else {
                notify(t("dashboard:layoutChanged"), "warning", t("dashboard:reviewDraft"))
            }
        } catch {
            if (!signal.aborted) {
                setPending({ ...recovery, message: t("dashboard:layoutCheckFailed") })
            }
        }
    }

    function save() {
        if (!draft || pending || conflicts.length || locked.current || invalidTitle) return
        const { submitted, revisit, unplaced } = reviewedDraft()
        if (!submitted) {
            notify(revisit ? t("dashboard:reviewLayout", { breakpoint: t(`dashboard:breakpoint_${revisit}`) })
                : t("dashboard:placeBeforeSave", { breakpoint: t(`dashboard:breakpoint_${unplaced}`) }), "warning")
            return
        }
        const submittedBatch = layoutBatch(submitted)
        const renames = titleChanges.filter(item => titles[item.id].value.trim() !== titles[item.id].base)
        if (!submittedBatch.items.length && !renames.length) {
            closeEditor()
            reportTourAction("layout-saved")
            return
        }
        return run(async signal => {
            if (!await saveTitles(renames, signal)) return
            if (!submittedBatch.items.length) {
                closeEditor()
                reportTourAction("layout-saved")
                notify(t("dashboard:titlesSaved"), "success")
                return
            }
            try {
                const saved = await mutation.mutateAsync(writeSignal => saveContainerLayouts(submittedBatch, writeSignal))
                signal.throwIfAborted()
                if (!savedBatch(saved, submittedBatch)) throw new Error("Unexpected saved layout")
                await publish(saved, signal)
                finishLayout(renames.length > 0)
            } catch (error) {
                signal.throwIfAborted()
                const failure = await containerFailure(error)
                signal.throwIfAborted()
                if (failure.uncertain || failure.status === 404 || failure.detail?.code === "layout_stale") {
                    await reviewLayout({ kind: "layout", batch: submittedBatch, submitted, interruption: interrupted(failure.detail),
                        mayHaveWritten: failure.uncertain, withTitles: renames.length > 0 }, signal)
                } else {
                    notify(failure.message ?? t("dashboard:layoutSaveFailed"), "error",
                        renames.length ? t("dashboard:changesToTitlesSaved") : undefined)
                }
            }
        })
    }

    async function saveTitles(renames, signal) {
        let confirmed = 0
        // The layout batch has a separate endpoint. Stop on the first unconfirmed title
        // and leave later titles and layout changes available for the next Save.
        for (const item of renames) {
            const entry = titles[item.id]
            const base = { ...containerSettings(item), title: entry.base }
            const desired = { ...base, title: entry.value.trim() }
            const result = await updateSettings(item, base, desired, { signal, quiet: true })
            signal.throwIfAborted()
            if (result?.close && !result.removed) {
                forgetTitle(item.id)
                setPartial(true)
                confirmed++
                continue
            }
            if (result?.removed) forgetTitle(item.id)
            if (result?.saved) rebaseTitle(result.saved)
            const earlierSaved = confirmed > 0 || partial
            if (result?.unresolved) {
                setPending({ kind: "title", item, base, desired,
                    message: (earlierSaved ? t("dashboard:earlierChangesSaved") : "") +
                        t("dashboard:titleUnverified") })
            } else {
                notify(result?.message ?? t("dashboard:saveStopped"), "warning",
                    earlierSaved ? t("dashboard:reviewRemainingAfterSave")
                        : t("dashboard:reviewRemainingBeforeSave"))
            }
            return false
        }
        return true
    }

    function rebaseTitle(saved) {
        setTitles(previous => {
            if (!previous[saved.id]) return previous
            return { ...previous, [saved.id]: { ...previous[saved.id], base: saved.title } }
        })
    }

    async function reviewTitle(recovery, signal) {
        const { item, base, desired } = recovery
        const result = await updateSettings(item, base, desired, { signal, checkOnly: true, quiet: true })
        if (result?.close) {
            forgetTitle(item.id)
            setPending(null)
            if (!result.removed) {
                setPartial(true)
                notify(t("dashboard:titleSaved"), "success")
            }
        } else if (result?.saved) {
            rebaseTitle(result.saved)
            setPending(null)
            notify(result.message, "warning")
        }
    }

    async function reviewMembership(operation, signal) {
        try {
            const latest = await readSnapshot(signal)
            const found = latest.items.find(item => item.id === operation.id)
            const verified = operation.kind === "add" ? found : !found
            const removedId = operation.kind === "remove" && verified ? operation.id : undefined
            rebaseMembership(latest, removedId)
            if (verified) {
                setPending(null)
                if (operation.kind === "add") {
                    setAddedContainerId(operation.id)
                    reportTourAction("container-added", found)
                    notify(t("dashboard:containerAdded"), "success")
                } else notify(t("dashboard:containerRemoved"), "success", t("dashboard:displayedItemsKept"))
            } else {
                setPending({ ...operation, reviewed: true, message: operation.kind === "add"
                    ? t("dashboard:addUnverified")
                    : t("dashboard:removeUnverified") })
            }
        } catch {
            if (signal.aborted) return
            setPending({ ...operation, message: operation.acknowledged
                ? t("dashboard:changeSavedCheck")
                : t("dashboard:changeUnverified") })
        }
    }

    function membership(kind, input, viewport) {
        if (!draft || pending || (kind === "add" && draft.base.items.length >= MAX_CONTAINERS_PER_USER)) return
        return run(async signal => {
            const operation = { kind, id: kind === "remove" ? input : undefined }
            try {
                if (kind === "add") {
                    const visibleDrafts = Object.fromEntries(Object.keys(DASHBOARD_COLUMNS).map(point => [
                        point, previewAt(point, measuredWidths.current[point] ?? DEFAULT_GRID_WIDTH[point]).items,
                    ]))
                    const { layout, blocked } = initialDashboardLayout(input.view, draft.base.items,
                        visibleDrafts, measuredWidths.current, viewport)
                    if (blocked) {
                        notify(t("dashboard:noSpace", { breakpoint: t(`dashboard:breakpoint_${blocked}`) }), "error")
                        return
                    }
                    const payload = { ...input, layout, expected_versions: draft.base.layout_versions }
                    const created = savedContainer(await mutation.mutateAsync(writeSignal =>
                        createContainer(payload, writeSignal)))
                    operation.id = created.id
                } else {
                    const deleted = await mutation.mutateAsync(writeSignal => deleteContainer(input, writeSignal))
                    if (deleted?.deleted !== 1) throw new Error("Unexpected removal response")
                }
                operation.acknowledged = true
            } catch (error) {
                signal.throwIfAborted()
                const failure = await containerFailure(error)
                if (!failure.uncertain && !(kind === "remove" && failure.status === 404)) {
                    if (failure.status === 409) {
                        const latest = await readSnapshot(signal).catch(() => null)
                        if (latest) {
                            rebaseMembership(latest)
                            requireReviewForInactiveChanges(latest)
                        }
                    }
                    if (!signal.aborted) notify(failure.message ?? t("dashboard:containersChangeFailed"), "error")
                    return
                }
                if (kind === "add") {
                    // This error identifies the insert from this request. A generic pending ID
                    // can refer to an earlier write and cannot confirm the new Add.
                    operation.id = failure.insertId
                }
            }
            signal.throwIfAborted()
            await reviewMembership(operation, signal)
            return { close: true }
        })
    }

    async function updateMetadata(saved, signal) {
        const update = item => item.id === saved.id ? { ...item, ...containerSettings(saved), updated_at: saved.updated_at } : item
        await publish(current => current && { ...current, items: current.items.map(update) }, signal)
        setDraft(previous => previous && {
            ...previous, base: { ...previous.base, items: previous.base.items.map(update) },
        })
    }

    async function updateSettings(item, base, desired, { signal, checkOnly = false, onUnavailable, quiet = false }) {
        let patch = settingsPatch(item.view, base, desired)
        const verifyTags = async () => {
            const unavailable = await findUnavailableTags([...base.filter_tags, ...desired.filter_tags], signal)
            onUnavailable?.(unavailable)
            base = withoutUnavailableTags(base, unavailable)
            desired = withoutUnavailableTags(desired, unavailable)
            patch = settingsPatch(item.view, base, desired)
        }
        if (hasFilterDraft(item.view) && "filter_tags" in patch) {
            try {
                await verifyTags()
            } catch {
                signal.throwIfAborted()
                return { unresolved: checkOnly, message: t("dashboard:tagVerificationFailed") }
            }
        }
        const read = async () => savedContainer(await fetchContainer(item.id, signal), item.id)
        const unverified = { unresolved: true, message: t("dashboard:settingsCheckFailed") }
        let saved
        let dispatched = false
        try {
            saved = await read()
            const latest = containerSettings(saved)
            if (!settingsMatch(latest, patch)) {
                if (checkOnly || settingsConflict(base, latest, patch)) {
                    await updateMetadata(saved, signal)
                    return { saved, message: checkOnly ? t("dashboard:settingsStillUnsaved")
                        : t("dashboard:settingsChanged") }
                }
                dispatched = true
                saved = savedContainer(await mutation.mutateAsync(writeSignal =>
                    patchContainer(item.id, settingsPatch(item.view, latest, { ...latest, ...patch }), writeSignal)), item.id)
                if (!settingsMatch(containerSettings(saved), patch)) throw new Error("Unexpected saved settings")
            }
        } catch (error) {
            signal.throwIfAborted()
            const failure = await containerFailure(error)
            if (hasFilterDraft(item.view) && dispatched && failure.status === 400 && failure.detail === "Invalid tag ids") {
                // The owner-scoped PATCH can reject a deletion that raced with preflight.
                await verifyTags().catch(() => null)
                const latest = await read().catch(() => null)
                signal.throwIfAborted()
                if (latest) await updateMetadata(latest, signal)
                return { saved: latest, message: t("dashboard:filterTagsChanged") }
            }
            if (failure.status === 404) {
                const latest = await readSnapshot(signal).catch(() => null)
                signal.throwIfAborted()
                if (latest && draft) rebaseMembership(latest)
                if (dispatched && patch.item_id) {
                    // A missing item can also produce a 404 on a Single settings PATCH.
                    if (!latest) return unverified
                    const container = latest.items.find(value => value.id === item.id)
                    if (container) return { saved: container, message: t("dashboard:selectedItemUnavailable") }
                }
                notify(t("dashboard:thisContainerRemoved"), "warning")
                return { close: true, removed: true }
            }
            if ((!dispatched && !checkOnly) || (!failure.uncertain && failure.status !== 409)) {
                const message = failure.message ?? (dispatched ? t("dashboard:settingsSaveFailed") : t("dashboard:settingsLoadFailed"))
                if (quiet) return { message }
                notify(message, "error")
                return
            }
            saved = await read().catch(() => null)
            signal.throwIfAborted()
            if (!saved) return unverified
            if (!settingsMatch(containerSettings(saved), patch)) {
                await updateMetadata(saved, signal)
                return { saved, message: t("dashboard:settingsStillUnsaved") }
            }
        }
        await updateMetadata(saved, signal)
        if (item.view === "single") reportTourAction("single-saved", saved)
        if (!quiet) notify(t("dashboard:settingsSaved"), "success")
        return { close: true }
    }

    function settings(item, base, desired, checkOnly = false, onUnavailable) {
        if (pending) return
        return run(signal => updateSettings(item, base, desired, { signal, checkOnly, onUnavailable }))
    }

    return {
        editing, items, preview, breakpoint, working, dirty, partial, conflicts, pending, invalidTitle, addedContainerId,
        titleFor: item => titles[item.id]?.value ?? item.title,
        changeTitle,
        start: () => {
            if (snapshot && !locked.current) {
                reviewedWidths.current = width ? { [breakpoint]: width } : {}
                setDraft(dashboardDraft(snapshot))
            }
        },
        cancel: () => {
            if (locked.current) return
            if (pending) void queryClient.invalidateQueries({ queryKey, exact: true })
            closeEditor()
        },
        move: (point, rectangles) => { if (!locked.current && !pending) setDraft(previous => previous && changeDraft(previous, point, rectangles)) },
        dismiss: (point, id) => setDraft(previous => previous && dismissLayoutConflict(previous, point, id)),
        review: () => pending && run(signal => {
            if (pending.kind === "layout") return reviewLayout(pending, signal)
            if (pending.kind === "title") return reviewTitle(pending, signal)
            return reviewMembership(pending, signal)
        }),
        acknowledgeReview: () => { if (pending?.reviewed && !locked.current) setPending(null) },
        rejectPlacement: () => notify(t("dashboard:invalidPosition"), "warning"),
        save, add: (data, viewport) => membership("add", data, viewport), remove: id => membership("remove", id), settings,
    }
}
