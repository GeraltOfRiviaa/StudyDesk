import { useTranslation } from "react-i18next"
import { useLayoutEffect, useRef, useState } from "react"
import { useForm } from "react-hook-form"
import { zodResolver } from "@hookform/resolvers/zod"
import { createEvent } from "@/api/eventsApi"
import { syncItemLinks } from "@/api/linkApi"
import { EventFields } from "@/components/events/EventFields"
import { ItemModalFooter } from "@/components/items/shared/ItemModalFooter"
import { ItemModalHeader } from "@/components/items/shared/ItemModalHeader"
import { ItemModalLayout } from "@/components/items/shared/ItemModalLayout"
import { ItemRelationsFields } from "@/components/items/shared/ItemRelationsFields"
import { Button } from "@/components/ui/button"
import { FieldGroup } from "@/components/ui/field"
import { useItemModal } from "@/context/ItemsModalContext"
import { definiteEventFailure, eventErrorMessage, useEventWork } from "@/hooks/useEventWork"
import { eventDefaults, eventFormSchema } from "@/lib/eventFields"
import { toast } from "@/lib/toast"
import { reportTourAction } from "@/onboarding/tourActions"

export function EventCreateModal({ onClose, initialDate = "", initialTagIds = [] }) {
    const { t } = useTranslation()
    const { openItem, registerNavigationGuard } = useItemModal()
    const { working, isWorking, signal, run } = useEventWork()
    const [anchor, setAnchor] = useState(null)
    const [error, setError] = useState("")
    const [uncertain, setUncertain] = useState(false)
    const unconfirmed = useRef(false)
    const allowClose = useRef(false)
    const form = useForm({
        defaultValues: { ...eventDefaults(), date: initialDate, tags: initialTagIds },
        resolver: zodResolver(eventFormSchema(() => ({ anchor }))),
    })
    const { isDirty } = form.formState

    useLayoutEffect(() => registerNavigationGuard(() => allowClose.current ||
        (!isWorking() && (!isDirty || window.confirm(t("events:discardDraft"))))), [registerNavigationGuard, isWorking, isDirty, t])

    function submit(fields) {
        if (unconfirmed.current) return
        return run(async write => {
            setError("")
            const links = form.getValues("links")
            try {
                const result = await write(async writeSignal => {
                    const { inserted_id: id } = await createEvent(fields, { signal: writeSignal })
                    signal.throwIfAborted()
                    if (typeof id !== "string" || !/^[a-f\d]{24}$/i.test(id)) throw new Error("Missing event ID")
                    if (!links.length) return { id, linksSaved: true }
                    try {
                        await syncItemLinks("event", id, links, { signal, writeSignal })
                        return { id, linksSaved: true }
                    } catch {
                        signal.throwIfAborted()
                        return { id, linksSaved: false }
                    }
                })
                if (signal.aborted) return
                allowClose.current = true
                if (!result.linksSaved) {
                    toast.add({ title: t("events:createdLinksPending"), type: "error" })
                    openItem("event", result.id, "update", { linkDraft: links })
                } else {
                    reportTourAction("event-created", { id: result.id, ...fields })
                    toast.add({ title: t("events:created"), type: "success" })
                    onClose()
                }
            } catch (error) {
                if (signal.aborted) return
                if (definiteEventFailure(error)) {
                    const message = await eventErrorMessage(error, t("events:reviewDetails"), form.setError)
                    if (signal.aborted) return
                    setError(message)
                    toast.add({ title: t("events:createFailed"), type: "error" })
                } else {
                    // A request without a confirmed ID may have created an Event. Do not send a second POST.
                    unconfirmed.current = true
                    setUncertain(true)
                    setError(t("events:checkLibrary"))
                    toast.add({ title: t("events:createUnconfirmed"), type: "error" })
                }
            }
        })
    }

    return (
        <form data-tour="event-create" noValidate onSubmit={event => form.handleSubmit(submit)(event)} className="flex min-h-0 flex-1 flex-col" aria-busy={working}>
            <ItemModalLayout header={<ItemModalHeader title={t("events:createEvent")} titleClassName="text-xl font-semibold sm:text-2xl" />}
                footer={<ItemModalFooter submitLabel={working ? t("events:creating") : t("shared:create")} submitDisabled={working || uncertain}
                    actions={<Button type="button" size="sm" variant="outline" onClick={onClose} disabled={working}>{t("shared:cancel")}</Button>}
                    className="flex-row flex-wrap justify-center sm:justify-center" />}>
                <FieldGroup className="mx-auto max-w-xl px-1 pb-1">
                    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
                    {uncertain && <Button type="button" size="sm" variant="outline" className="self-start" onClick={onClose}>{t("events:backLibrary")}</Button>}
                    <div className="grid gap-4" data-tour="event-fields">
                        <EventFields form={form} anchor={anchor} onAnchorChange={setAnchor} disabled={working || uncertain} />
                    </div>
                    <ItemRelationsFields control={form.control} disabled={working || uncertain} />
                </FieldGroup>
            </ItemModalLayout>
        </form>
    )
}
