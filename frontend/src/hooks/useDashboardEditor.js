import { useLayoutEffect, useRef, useState } from "react"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import {
    containerFailure, createContainer, deleteContainer, fetchContainer, fetchContainers, patchContainer, saveContainerLayouts,
} from "@/api/containersApi"
import { findUnavailableTags } from "@/api/tagLookup"
import { containersKey } from "@/hooks/useContainers"
import {
    changeDraft, dashboardDraft, dismissLayoutConflict, draftConflicts, draftItems, layoutBatch, rebaseDashboardDraft,
} from "@/lib/dashboardDraft"
import { MAX_CONTAINERS_PER_USER, sameRectangle } from "@/lib/dashboardLayout"
import { containerSettings, hasFilterDraft, settingsConflict, settingsMatch, settingsPatch, withoutUnavailableTags } from "@/lib/dashboardSettings"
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

export function useDashboardEditor(session, snapshot) {
    const [draft, setDraft] = useState(null)
    const [notice, setNotice] = useState("")
    const [pending, setPending] = useState(null)
    const [partial, setPartial] = useState(false)
    const [working, setWorking] = useState(false)
    const locked = useRef(false)
    const lifetime = useRef(null)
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

    const batch = draft && layoutBatch(draft)
    const conflicts = draft ? draftConflicts(draft) : []
    const dirty = Boolean(batch?.items.length || conflicts.length || pending)

    function live(signal = lifetime.current) {
        return !session.signal.aborted && signal && !signal.aborted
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
            if (!signal.aborted) {
                toast.add({ title: "Could not complete the Dashboard operation", type: "error" })
                return { message: "Could not complete the Dashboard operation." }
            }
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

    function finishLayout() {
        setDraft(null)
        setPending(null)
        setPartial(false)
        setNotice("")
        toast.add({ title: "Dashboard layout saved", type: "success" })
    }

    async function reviewLayout(recovery, signal) {
        setPending(recovery)
        if (recovery.mayHaveWritten) setPartial(true)
        try {
            const latest = await readSnapshot(signal)
            if (savedBatch(latest, recovery.batch)) {
                finishLayout()
                return
            }
            setDraft(rebaseDashboardDraft(draft, latest, recovery.interruption))
            setPending(null)
            setNotice(recovery.mayHaveWritten
                ? "The save was interrupted. Review the current layout and save any remaining changes."
                : "The saved layout changed. Review your draft and save again.")
        } catch {
            if (!signal.aborted) setNotice("Could not check the saved layout. Your draft is still available.")
        }
    }

    function save() {
        if (!draft || pending || conflicts.length || locked.current) return
        if (!batch.items.length) {
            setDraft(null)
            setPartial(false)
            setNotice("")
            return
        }
        return run(async signal => {
            try {
                const saved = await mutation.mutateAsync(writeSignal => saveContainerLayouts(batch, writeSignal))
                signal.throwIfAborted()
                if (!savedBatch(saved, batch)) throw new Error("Unexpected saved layout")
                await publish(saved, signal)
                finishLayout()
            } catch (error) {
                signal.throwIfAborted()
                const failure = await containerFailure(error)
                signal.throwIfAborted()
                if (failure.uncertain || failure.status === 404 || failure.detail?.code === "layout_stale") {
                    await reviewLayout({ kind: "layout", batch, interruption: interrupted(failure.detail),
                        mayHaveWritten: failure.uncertain }, signal)
                } else {
                    setNotice(failure.message ?? "Could not save this layout.")
                }
            }
        })
    }

    async function reviewMembership(operation, signal) {
        try {
            const latest = await readSnapshot(signal)
            const found = latest.items.some(item => item.id === operation.id)
            const verified = operation.kind === "add" ? found : !found
            const removedId = operation.kind === "remove" && verified ? operation.id : undefined
            setDraft(previous => previous && rebaseDashboardDraft(previous, latest, undefined, removedId))
            if (verified) {
                setPending(null)
                setNotice(operation.kind === "add" ? "Container added." : "Container removed. Its displayed items were kept.")
                toast.add({ title: operation.kind === "add" ? "Container added" : "Container removed", type: "success" })
            } else {
                setPending({ ...operation, reviewed: true })
                setNotice(operation.kind === "add"
                    ? "The Add could not be verified. Review the current containers before starting a new Add."
                    : "The container is still present. Check again or review the Dashboard before retrying.")
            }
        } catch {
            if (signal.aborted) return
            setPending(operation)
            setNotice(operation.acknowledged
                ? "Your change was saved. Reload the Dashboard to continue editing."
                : "Could not verify the change. Check the saved Dashboard before continuing.")
        }
    }

    function membership(kind, input) {
        if (!draft || pending || (kind === "add" && draft.base.items.length >= MAX_CONTAINERS_PER_USER)) return
        return run(async signal => {
            const operation = { kind, id: kind === "remove" ? input : undefined }
            try {
                if (kind === "add") {
                    const created = savedContainer(await mutation.mutateAsync(writeSignal =>
                        createContainer(input, writeSignal)))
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
                        if (latest) setDraft(previous => previous && rebaseDashboardDraft(previous, latest))
                    }
                    return { message: failure.message ?? "Could not change the Dashboard containers." }
                }
                if (kind === "add") {
                    // This error identifies the insert from this request. A generic pending ID
                    // can refer to an earlier write and cannot confirm the new Add.
                    operation.id = failure.message?.match(/\(ID: ([a-f0-9]{24})\)\.$/)?.[1]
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

    function settings(item, base, desired, checkOnly = false, onUnavailable) {
        if (pending) return
        return run(async signal => {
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
                    return { unresolved: checkOnly, message: "Could not verify the filter tags. Try again." }
                }
            }
            const read = async () => savedContainer(await fetchContainer(item.id, signal), item.id)
            let saved
            let dispatched = false
            try {
                saved = await read()
                const latest = containerSettings(saved)
                if (!settingsMatch(latest, patch)) {
                    if (checkOnly || settingsConflict(base, latest, patch)) {
                        await updateMetadata(saved, signal)
                        return { saved, message: checkOnly ? "Some settings are still unsaved. Review before saving again."
                            : "The saved settings changed. Review your draft before saving again." }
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
                    return { saved: latest, message: "Filter tags changed while saving. Review the draft before trying again." }
                }
                if (failure.status === 404) {
                    const latest = await readSnapshot(signal).catch(() => null)
                    if (latest) setDraft(previous => previous && rebaseDashboardDraft(previous, latest))
                    if (!signal.aborted) setNotice("This container was removed.")
                    return { close: true }
                }
                if (!dispatched && !checkOnly) return { message: failure.message ?? "Could not load the saved settings." }
                if (!failure.uncertain && failure.status !== 409) {
                    return { message: failure.message ?? "Could not save these settings." }
                }
                saved = await read().catch(() => null)
                signal.throwIfAborted()
                if (!saved) return { unresolved: true, message: "Could not verify the settings. Check before trying again." }
                if (!settingsMatch(containerSettings(saved), patch)) {
                    await updateMetadata(saved, signal)
                    return { saved, message: "Some settings are still unsaved. Review before saving again." }
                }
            }
            await updateMetadata(saved, signal)
            toast.add({ title: "Container settings saved", type: "success" })
            return { close: true }
        })
    }

    return {
        editing: !!draft, items: draft ? draftItems(draft) : snapshot?.items, working, dirty, partial, conflicts, pending, notice,
        start: () => { if (snapshot && !locked.current) { setDraft(dashboardDraft(snapshot)); setNotice("") } },
        cancel: () => {
            if (locked.current) return
            if (pending) void queryClient.invalidateQueries({ queryKey, exact: true })
            setDraft(null); setPending(null); setPartial(false); setNotice("")
        },
        move: (point, rectangles) => { if (!locked.current && !pending) setDraft(previous => previous && changeDraft(previous, point, rectangles)) },
        dismiss: (point, id) => setDraft(previous => previous && dismissLayoutConflict(previous, point, id)),
        review: () => pending && run(signal => pending.kind === "layout" ? reviewLayout(pending, signal) : reviewMembership(pending, signal)),
        acknowledgeReview: () => { if (pending?.reviewed && !locked.current) { setPending(null); setNotice("") } },
        save, add: data => membership("add", data), remove: id => membership("remove", id), settings,
    }
}
