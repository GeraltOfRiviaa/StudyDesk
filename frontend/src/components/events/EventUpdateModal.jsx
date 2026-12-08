import { useLayoutEffect, useRef, useState } from "react"
import { useQueryClient } from "@tanstack/react-query"
import { useForm, useWatch } from "react-hook-form"
import { zodResolver } from "@hookform/resolvers/zod"
import { deleteEvent, excludeOccurrence, getEvent, restoreOccurrence, updateEvent } from "@/api/eventsApi"
import { syncItemLinks } from "@/api/linkApi"
import { EventExclusions } from "@/components/events/EventExclusions"
import { EventFields } from "@/components/events/EventFields"
import { EventView } from "@/components/events/EventView"
import { ItemDetailsState } from "@/components/items/shared/ItemDetailsState"
import { ItemModalFooter } from "@/components/items/shared/ItemModalFooter"
import { ItemModalHeader } from "@/components/items/shared/ItemModalHeader"
import { ItemModalLayout } from "@/components/items/shared/ItemModalLayout"
import { ItemRelationsFields } from "@/components/items/shared/ItemRelationsFields"
import { ItemViewModeSwitch } from "@/components/items/shared/ItemViewModeSwitch"
import { Button } from "@/components/ui/button"
import { FieldGroup } from "@/components/ui/field"
import { useUser } from "@/context/AuthContext"
import { useItemModal } from "@/context/ItemsModalContext"
import {
    definiteEventFailure, eventErrorMessage, eventKey, getEventLinks, readEventState, useEventLinks, useEventWork,
} from "@/hooks/useEventWork"
import { useItemEditorDetail } from "@/hooks/useItemPreview"
import { useItemViewMode } from "@/hooks/useItemViewMode"
import { useTagLookup } from "@/hooks/useTagLookup"
import { eventDefaults, eventFormSchema, remainingEventPatch } from "@/lib/eventFields"
import { rebaseItemLinks, sameItemLinks } from "@/lib/itemLinks"
import { toast } from "@/lib/toast"

function EventEditor({ initialEvent, linkDraft, onClose }) {
    const id = initialEvent.id
    const { session } = useUser()
    const queryClient = useQueryClient()
    const { registerNavigationGuard } = useItemModal()
    const { working, isWorking, signal, run } = useEventWork()
    const linksQuery = useEventLinks(id)
    const [saved, setSaved] = useState(initialEvent)
    const [savedSchedule, setSavedSchedule] = useState(initialEvent)
    const [anchor, setAnchor] = useState(initialEvent.start_time)
    const [error, setError] = useState("")
    const [exclusionError, setExclusionError] = useState("")
    const [review, setReview] = useState(null)
    const [operation, setOperation] = useState(null)
    const [discardedLinkDraft, setDiscardedLinkDraft] = useState(false)
    const allowClose = useRef(false)
    const savedLinks = useRef(null)
    const form = useForm({
        defaultValues: eventDefaults(initialEvent), resolver: zodResolver(eventFormSchema(() => ({ saved, anchor }))),
    })
    const { control, getValues, register, reset, resetField, setValue, formState: { isDirty, isSubmitting, defaultValues } } = form
    const [links, tagIds, draftRepeats] = useWatch({ control, name: ["links", "tags", "repeat.enabled"] })
    const blocked = working || !!review
    const hasDraft = isDirty || (!!linkDraft?.length && !discardedLinkDraft && !linksQuery.data)
    const { viewMode, onViewModeChange, canDiscardDraft } = useItemViewMode({
        itemType: "event", isDirty: hasDraft, resetDraft, isBlocked: () => !!review || isSubmitting || isWorking(),
    })
    const tags = useTagLookup(viewMode ? saved.tags : tagIds)

    useLayoutEffect(() => {
        if (!linksQuery.data || savedLinks.current !== null || signal.aborted) return
        savedLinks.current = linksQuery.data
        // The link selector is unmounted in View, but resetField needs the field registered.
        register("links")
        resetField("links", { defaultValue: linksQuery.data })
        if (linkDraft?.length && !discardedLinkDraft) {
            const draft = rebaseItemLinks(linksQuery.data, [], linkDraft)
            if (!sameItemLinks(draft, linksQuery.data)) setValue("links", draft, { shouldDirty: true })
        }
    }, [discardedLinkDraft, linkDraft, linksQuery.data, register, resetField, setValue, signal])

    useLayoutEffect(() => registerNavigationGuard(() => allowClose.current ||
        (!isWorking() && canDiscardDraft())),
    [registerNavigationGuard, isWorking, canDiscardDraft])

    function resetDraft() {
        // Restore the saved instant as well as local fields after a draft timezone change.
        reset(eventDefaults(saved, savedLinks.current ?? []))
        setAnchor(saved.start_time)
        // A late link response must not reapply additions the user just discarded.
        setDiscardedLinkDraft(true)
        setError("")
        setExclusionError("")
    }

    function close(message) {
        allowClose.current = true
        toast.add({ title: message, type: "success" })
        onClose()
    }

    function adoptExclusions(latest) {
        // The exclusion endpoint edits the saved series. Keep the form and its dirty fields intact.
        setSavedSchedule(latest)
        setSaved(previous => ({ ...previous, exceptions: latest.exceptions, updated_at: latest.updated_at }))
        queryClient.setQueryData(eventKey(session.userId, id, "detail"), latest)
    }

    function reconcileMetadata(latest, submitted) {
        const remaining = remainingEventPatch(submitted, latest)
        const intended = { ...latest, ...remaining }
        const baseline = eventDefaults(latest, savedLinks.current ?? [])
        const draft = eventDefaults(intended, getValues("links"))
        setSaved(latest)
        setSavedSchedule(latest)
        setAnchor(intended.start_time)
        queryClient.setQueryData(eventKey(session.userId, id, "detail"), latest)
        reset(baseline)
        for (const [field, value] of Object.entries(draft)) {
            if (JSON.stringify(value) !== JSON.stringify(baseline[field])) setValue(field, value, { shouldDirty: true })
        }
        return Object.keys(remaining).length === 0
    }

    function reconcileLinks(latest, draft) {
        const intended = rebaseItemLinks(latest, savedLinks.current ?? [], draft)
        savedLinks.current = latest
        resetField("links", { defaultValue: latest })
        if (!sameItemLinks(intended, latest)) setValue("links", intended, { shouldDirty: true })
        queryClient.setQueryData(eventKey(session.userId, id, "links"), latest)
    }

    async function readBack(pending) {
        const forLinks = pending.kind === "links"
        const current = await readEventState(forLinks ? getEventLinks : getEvent, id, signal)
        if (signal.aborted) return false
        if (current.missing) {
            close("Event is no longer available")
            return false
        }
        if (!current.value) {
            setReview(pending)
            setError(`Could not reload ${forLinks ? "links" : "the event"}. Reload the current values before writing again.`)
            return false
        }

        setReview(null)
        if (forLinks) {
            reconcileLinks(current.value, pending.links)
            setError("Review the remaining link changes before saving again.")
        } else if (pending.kind === "delete") {
            adoptExclusions(current.value)
            setError("The event still exists. Review it before retrying deletion.")
        } else if (pending.kind === "exclusions") {
            adoptExclusions(current.value)
            setError("")
            const applied = current.value.exceptions.includes(pending.date) === pending.exclude
            setExclusionError(applied ? "" : "The saved exclusion did not change. You can try again.")
            if (applied) toast.add({ title: pending.exclude ? "Occurrence excluded" : "Occurrence restored", type: "success" })
            return applied
        } else {
            const applied = reconcileMetadata(current.value, pending.fields)
            if (applied && !pending.links) close("Event updated")
            else setError(applied ? "Event details saved. Link changes are pending." : "Review the remaining event changes before saving again.")
        }
        return false
    }

    function save(fields) {
        if (viewMode || review || isWorking()) return
        const currentLinks = getValues("links")
        const wantedLinks = savedLinks.current && !sameItemLinks(currentLinks, savedLinks.current) ? currentLinks : null
        if (!Object.keys(fields).length && !wantedLinks) return
        if (Object.hasOwn(fields, "exceptions") &&
            !window.confirm("Turn off repetition and remove all saved exclusions for this event?")) return

        return run(async write => {
            setOperation("save")
            setError("")
            const outcome = await write(async writeSignal => {
                let latest
                if (Object.keys(fields).length) {
                    try {
                        latest = await updateEvent(id, fields, { signal: writeSignal })
                    } catch (error) {
                        return { kind: "event", error }
                    }
                }
                signal.throwIfAborted()
                if (wantedLinks) {
                    try {
                        await syncItemLinks("event", id, wantedLinks, { signal, writeSignal })
                    } catch (error) {
                        return { kind: "links", error, latest }
                    }
                }
                return { latest }
            }).catch(error => ({ kind: "event", error }))
            if (signal.aborted) return
            if (!outcome.kind) {
                if (outcome.latest) queryClient.setQueryData(eventKey(session.userId, id, "detail"), outcome.latest)
                close("Event updated")
                return
            }
            if (outcome.kind === "event" && definiteEventFailure(outcome.error)) {
                const message = await eventErrorMessage(outcome.error, "Review the event details and try again.", form.setError)
                if (!signal.aborted) setError(message)
            } else {
                if (outcome.latest) reconcileMetadata(outcome.latest, {})
                await readBack({ kind: outcome.kind, fields, links: wantedLinks })
            }
            if (!signal.aborted) toast.add({ title: outcome.kind === "links" ? "Some link changes could not be confirmed" : "Could not save event changes", type: "error" })
        })
    }

    function remove() {
        if (viewMode || review || isWorking() || !window.confirm(`Delete “${saved.title}”, including the entire series and its links?`)) return
        return run(async write => {
            setOperation("delete")
            setError("")
            try {
                const result = await write(signal => deleteEvent(id, { signal }), { containers: true })
                if (signal.aborted) return
                if (result?.deleted === 1) close("Event deleted")
                else await readBack({ kind: "delete" })
            } catch (error) {
                if (signal.aborted) return
                if (error instanceof Response && error.status === 404) close("Event is no longer available")
                else if (definiteEventFailure(error)) {
                    const message = await eventErrorMessage(error, "Could not delete the event.")
                    if (!signal.aborted) setError(message)
                } else await readBack({ kind: "delete" })
                if (!signal.aborted) toast.add({ title: "Could not confirm event deletion", type: "error" })
            }
        })
    }

    function changeExclusion(date, exclude) {
        if (review) return false
        return run(async write => {
            setOperation("exclusions")
            setExclusionError("")
            try {
                const load = exclude ? excludeOccurrence : restoreOccurrence
                const latest = await write(signal => load(id, date, { signal }))
                if (signal.aborted) return false
                adoptExclusions(latest)
                toast.add({ title: exclude ? "Occurrence excluded" : "Occurrence restored", type: "success" })
                return true
            } catch (error) {
                if (signal.aborted) return false
                if (!definiteEventFailure(error)) return readBack({ kind: "exclusions", date, exclude })
                const description = await eventErrorMessage(error, "Could not change the excluded date.")
                if (!signal.aborted) setExclusionError(description)
                return false
            }
        })
    }

    const linksStatus = !linksQuery.data && (linksQuery.isError ? <div className="flex flex-wrap items-center gap-2">
        <span role="alert">Could not load links.</span>
        <Button type="button" size="sm" variant="outline" disabled={blocked || linksQuery.isFetching}
            onClick={() => linksQuery.refetch({ cancelRefetch: false })}>Retry links</Button>
    </div> : <p role="status">Loading links…</p>)

    return (
        <form noValidate onSubmit={event => form.handleSubmit(save)(event)} className="flex min-h-0 flex-1 flex-col" aria-busy={working}>
            <ItemModalLayout
                header={<ItemModalHeader title={saved.title} tags={tags} links={viewMode ? defaultValues.links : links}
                    titleClassName="mb-1 text-xl font-semibold sm:text-2xl" badgesClassName="max-h-[min(6rem,18dvh)] overflow-y-auto">
                    <ItemViewModeSwitch name="event-view-mode" viewMode={viewMode} onViewModeChange={onViewModeChange}
                        disabled={blocked || isSubmitting} />
                </ItemModalHeader>}
                footer={<ItemModalFooter viewMode={viewMode} submitLabel={working && operation === "save" ? "Saving…" : "Save changes"}
                    submitDisabled={blocked || !hasDraft} onDelete={remove} deleteDisabled={blocked}
                    onCancel={onClose} cancelDisabled={working} className="flex-row flex-wrap justify-center sm:justify-center" />}>
                {viewMode ? <div className="mx-auto max-w-xl space-y-3 px-1 pb-1">
                    <EventView event={saved} />
                    {hasDraft && <p className="text-sm text-muted-foreground">Some links are pending. Switch to Edit to review them.</p>}
                    {linksStatus}
                </div> : <FieldGroup className="mx-auto max-w-xl px-1 pb-1">
                    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
                    {review && <Button type="button" size="sm" variant="outline" disabled={working} className="self-start"
                        onClick={() => run(() => readBack(review))}>{review.kind === "links" ? "Reload links" : "Reload event"}</Button>}
                    <EventFields form={form} anchor={anchor} onAnchorChange={setAnchor} disabled={blocked} />
                    {savedSchedule.repetition && <>
                        {!draftRepeats && saved.exceptions.length > 0 && <p className="text-sm text-muted-foreground">
                            Turning off repetition will clear the saved exclusions when you save.
                        </p>}
                        <EventExclusions event={savedSchedule} onChange={changeExclusion} disabled={blocked} error={exclusionError} />
                    </>}
                    <ItemRelationsFields control={control} sourceType="event" sourceId={id} disabled={blocked}
                        linksDisabled={!linksQuery.data} linksStatus={linksStatus} />
                </FieldGroup>}
            </ItemModalLayout>
        </form>
    )
}

export function EventUpdateModal({ id, linkDraft, onClose }) {
    const detail = useItemEditorDetail("event", id)
    return (
        <ItemDetailsState label="event" loading={!detail.data} error={!detail.data && detail.isError} onRetry={() => detail.refetch()}>
            {detail.data && <EventEditor initialEvent={detail.data} onClose={onClose} linkDraft={linkDraft} />}
        </ItemDetailsState>
    )
}
