import i18n from "../../i18n/index.js"
import { useEffect, useEffectEvent } from "react"
import { useQueryClient } from "@tanstack/react-query"
import { api } from "@/api/client"
import { fetchEventOccurrences } from "@/api/eventsApi"
import { useUser } from "@/context/AuthContext"
import { useItemModal } from "@/context/ItemsModalContext"
import { describeIndividualReminder } from "@/lib/eventReminders"
import { startReminderMonitor } from "@/lib/reminderMonitor"
import { toast } from "@/lib/toast"

function presentReminder(details, { signal, onPresented, onClose }, openEvent) {
    return new Promise(resolve => {
        if (signal.aborted) { resolve(false); return }
        const { eventId, title, description } = details
        let relativeTimer
        let displayedText = description
        const id = toast.add({
            title, description, type: "info", timeout: 8_000,
            actionProps: eventId ? {
                children: i18n.t("events:openEvent"),
                onClick: () => { if (!signal.aborted) openEvent(eventId) },
            } : undefined,
            data: {
                onPresented: () => {
                    if (onPresented()) {
                        clearTimeout(deadline)
                        if (eventId) {
                            // Keep the delivery status fixed while the relative start label moves with the clock.
                            const deliveredAt = Date.now()
                            const refreshText = () => {
                                const next = describeIndividualReminder(details, Date.now(), deliveredAt)
                                if (next !== displayedText) {
                                    displayedText = next
                                    toast.update(id, { description: next })
                                }
                            }
                            refreshText()
                            relativeTimer = setInterval(refreshText, 1_000)
                        }
                        resolve(true)
                    } else close()
                },
            },
            onClose: () => {
                clearTimeout(deadline)
                clearInterval(relativeTimer)
                signal.removeEventListener("abort", close)
                onClose()
                resolve(false)
            },
        })
        const close = () => toast.close(id)
        // A toast behind other notifications may never visibly render.
        const deadline = setTimeout(close, 2_000)
        signal.addEventListener("abort", close, { once: true })
    })
}

export function EventReminderManager() {
    const { session, refreshUser } = useUser()
    const { openItem } = useItemModal()
    const queryClient = useQueryClient()
    const openEvent = useEffectEvent(id => openItem("event", id))

    useEffect(() => {
        async function verifyOwner(userId, signal) {
            try {
                const owner = await api("/auth/user", { signal, cache: "no-store" })
                signal.throwIfAborted()
                if (owner?.id === userId) return
            } catch (error) {
                if (signal.aborted || !(error instanceof Response) || error.status !== 401) throw error
            }
            // Let the existing provider retire or replace the session and its caches.
            void refreshUser()
            throw new Error("Reminder owner could not be verified")
        }

        return startReminderMonitor({
            session, queryClient, verifyOwner, loadPage: fetchEventOccurrences,
            present: (details, callbacks) => presentReminder(details, callbacks, id => openEvent(id)),
        })
    }, [session, queryClient, refreshUser])

    return null
}
