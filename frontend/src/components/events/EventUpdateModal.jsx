import { useTranslation } from "react-i18next"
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
import { reportTourAction } from "@/onboarding/tourActions"

function EventEditor({ initialEvent, linkDraft, onClose }) {
    const { t } = useTranslation()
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
            close(t("events:unavailable"))
            return false
        }
        if (!current.value) {
            setReview(pending)
            setError(t(forLinks ? "events:reloadLinksFailed" : "events:reloadEventFailed"))
            return false
        }

        setReview(null)
        if (forLinks) {
            reconcileLinks(current.value, pending.links)
            setError(t("events:reviewLinkChanges"))
        } else if (pending.kind === "delete") {
            adoptExclusions(current.value)
            setError(t("events:reviewDeletion"))
        } else if (pending.kind === "exclusions") {
            adoptExclusions(current.value)
            setError("")
            const applied = current.value.exceptions.includes(pending.date) === pending.exclude
            setExclusionError(applied ? "" : t("events:exclusionUnchanged"))
            if (applied) toast.add({ title: pending.exclude ? t("events:occurrenceExcluded") : t("events:occurrenceRestored"), type: "success" })
            return applied
        } else {
            const applied = reconcileMetadata(current.value, pending.fields)
            if (applied && !pending.links) {
                reportTourAction("event-saved", current.value)
                close(t("events:updated"))
            }
            else setError(applied ? t("events:savedLinksPending") : t("events:reviewChanges"))
        }
        return false
    }

    function save(fields) {
        if (viewMode || review || isWorking()) return
        const currentLinks = getValues("links")
        const wantedLinks = savedLinks.current && !sameItemLinks(currentLinks, savedLinks.current) ? currentLinks : null
        if (!Object.keys(fields).length && !wantedLinks) return
        if (Object.hasOwn(fields, "exceptions") &&
            !window.confirm(t("events:confirmStopRecurrence"))) return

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
                if (outcome.latest) {
                    queryClient.setQueryData(eventKey(session.userId, id, "detail"), outcome.latest)
                    reportTourAction("event-saved", outcome.latest)
                }
                close(t("events:updated"))
                return
            }
            if (outcome.kind === "event" && definiteEventFailure(outcome.error)) {
                const message = await eventErrorMessage(outcome.error, t("events:reviewDetails"), form.setError)
                if (!signal.aborted) setError(message)
            } else {
                if (outcome.latest) reconcileMetadata(outcome.latest, {})
                await readBack({ kind: outcome.kind, fields, links: wantedLinks })
            }
            if (!signal.aborted) toast.add({ title: outcome.kind === "links" ? t("events:linksUnconfirmed") : t("events:updateFailed"), type: "error" })
        })
    }

    function remove() {
        if (viewMode || review || isWorking() || !window.confirm(t("events:confirmDelete", { title: saved.title }))) return
        return run(async write => {
            setOperation("delete")
            setError("")
            try {
                const result = await write(signal => deleteEvent(id, { signal }), { containers: true })
                if (signal.aborted) return
                if (result?.deleted === 1) close(t("events:deleted"))
                else await readBack({ kind: "delete" })
            } catch (error) {
                if (signal.aborted) return
                if (error instanceof Response && error.status === 404) close(t("events:unavailable"))
                else if (definiteEventFailure(error)) {
                    const message = await eventErrorMessage(error, t("events:deleteFailed"))
                    if (!signal.aborted) setError(message)
                } else await readBack({ kind: "delete" })
                if (!signal.aborted) toast.add({ title: t("events:deleteUnconfirmed"), type: "error" })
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
                toast.add({ title: exclude ? t("events:occurrenceExcluded") : t("events:occurrenceRestored"), type: "success" })
                return true
            } catch (error) {
                if (signal.aborted) return false
                if (!definiteEventFailure(error)) return readBack({ kind: "exclusions", date, exclude })
                const description = await eventErrorMessage(error, t("events:exclusionFailed"))
                if (!signal.aborted) setExclusionError(description)
                return false
            }
        })
    }

    const linksStatus = !linksQuery.data && (linksQuery.isError ? <div className="flex flex-wrap items-center gap-2">
        <span role="alert">{t("events:loadLinksFailed")}</span>
        <Button type="button" size="sm" variant="outline" disabled={blocked || linksQuery.isFetching}
            onClick={() => linksQuery.refetch({ cancelRefetch: false })}>{t("events:retryLinks")}</Button>
    </div> : <p role="status">{t("events:loadingLinks")}</p>)

    return (
        <form noValidate onSubmit={event => form.handleSubmit(save)(event)} className="flex min-h-0 flex-1 flex-col" aria-busy={working}>
            <ItemModalLayout
                header={<ItemModalHeader title={saved.title} tags={tags} links={viewMode ? defaultValues.links : links}
                    titleClassName="mb-1 text-xl font-semibold sm:text-2xl" badgesClassName="max-h-[min(6rem,18dvh)] overflow-y-auto">
                    <ItemViewModeSwitch name="event-view-mode" viewMode={viewMode} onViewModeChange={onViewModeChange}
                        disabled={blocked || isSubmitting} />
                </ItemModalHeader>}
                footer={<ItemModalFooter viewMode={viewMode} submitLabel={working && operation === "save" ? t("events:saving") : t("events:saveChanges")}
                    submitDisabled={blocked || !hasDraft} onDelete={remove} deleteDisabled={blocked}
                    className="flex-row flex-wrap justify-center sm:justify-center" />}>
                {viewMode ? <div className="mx-auto max-w-xl space-y-3 px-1 pb-1">
                    <EventView event={saved} />
                    {hasDraft && <p className="text-sm text-muted-foreground">{t("events:editPendingLinks")}</p>}
                    {linksStatus}
                </div> : <FieldGroup className="mx-auto max-w-xl px-1 pb-1">
                    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
                    {review && <Button type="button" size="sm" variant="outline" disabled={working} className="self-start"
                        onClick={() => run(() => readBack(review))}>{review.kind === "links" ? t("events:reloadLinks") : t("events:reloadEvent")}</Button>}
                    <div className="grid gap-4" data-tour="event-update">
                        <EventFields form={form} anchor={anchor} onAnchorChange={setAnchor} disabled={blocked} />
                    </div>
                    {savedSchedule.repetition && <>
                        {!draftRepeats && saved.exceptions.length > 0 && <p className="text-sm text-muted-foreground">
                            {t("events:exclusionsCleared")}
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
