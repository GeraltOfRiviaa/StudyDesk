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

export function EventCreateModal({ onClose, initialDate = "", initialTagIds = [] }) {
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
        (!isWorking() && (!isDirty || window.confirm("Discard this event draft?")))), [registerNavigationGuard, isWorking, isDirty])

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
                    toast.add({ title: "Event created. Some links are pending.", type: "error" })
                    openItem("event", result.id, "update", { linkDraft: links })
                } else {
                    toast.add({ title: "Event created", type: "success" })
                    onClose()
                }
            } catch (error) {
                if (signal.aborted) return
                if (definiteEventFailure(error)) {
                    const message = await eventErrorMessage(error, "Review the event details and try again.", form.setError)
                    if (signal.aborted) return
                    setError(message)
                    toast.add({ title: "Could not create event", type: "error" })
                } else {
                    // A request without a confirmed ID may have created an Event. Do not send a second POST.
                    unconfirmed.current = true
                    setUncertain(true)
                    setError("Could not confirm creation. Check the Library before creating another event.")
                    toast.add({ title: "Could not confirm event creation", type: "error" })
                }
            }
        })
    }

    return (
        <form noValidate onSubmit={event => form.handleSubmit(submit)(event)} className="flex min-h-0 flex-1 flex-col" aria-busy={working}>
            <ItemModalLayout header={<ItemModalHeader title="Create Event" titleClassName="text-xl font-semibold sm:text-2xl" />}
                footer={<ItemModalFooter submitLabel={working ? "Creating…" : "Create"} submitDisabled={working || uncertain}
                    actions={<Button type="button" size="sm" variant="outline" onClick={onClose} disabled={working}>Cancel</Button>}
                    className="flex-row flex-wrap justify-center sm:justify-center" />}>
                <FieldGroup className="mx-auto max-w-xl px-1 pb-1">
                    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
                    {uncertain && <Button type="button" size="sm" variant="outline" className="self-start" onClick={onClose}>Back to Library</Button>}
                    <EventFields form={form} anchor={anchor} onAnchorChange={setAnchor} disabled={working || uncertain} />
                    <ItemRelationsFields control={form.control} disabled={working || uncertain} />
                </FieldGroup>
            </ItemModalLayout>
        </form>
    )
}
