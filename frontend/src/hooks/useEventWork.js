import { useCallback, useRef, useState } from "react"
import { useMutation, useQuery } from "@tanstack/react-query"
import { formatApiError, formatValidationIssue, readApiError } from "@/api/errors"
import { getItemLinks } from "@/api/linkApi"
import { useUser } from "@/context/AuthContext"
import { useItemModal } from "@/context/ItemsModalContext"
import { useModalWork } from "@/hooks/useModalWork"
import { itemPreviewKey } from "@/lib/accountQueries"
import { eventScheduleMutationKey } from "@/lib/reminderMonitor"

export const eventKey = (userId, id, part) => part === "detail"
    ? itemPreviewKey(userId, "event", id) : ["events", userId, id, part]
export const getEventLinks = (id, options) => getItemLinks("event", id, options)

export function useEventLinks(id) {
    const { session } = useUser()
    const { activeItem } = useItemModal()
    return useQuery({
        queryKey: eventKey(session.userId, id, "links"),
        queryFn: ({ signal }) => getEventLinks(id, { signal: AbortSignal.any([signal, session.signal, activeItem.signal]) }),
        retry: false, gcTime: 0, refetchOnMount: "always", refetchOnWindowFocus: false, refetchOnReconnect: false,
    })
}

export function useEventWork() {
    const { session } = useUser()
    const { signal, write } = useModalWork()
    const lock = useRef(false)
    const [working, setWorking] = useState(false)
    const isWorking = useCallback(() => lock.current, [])
    const mutation = useMutation({
        mutationKey: eventScheduleMutationKey(session), retry: false, networkMode: "always",
        mutationFn: ({ request, options }) => write(request, options),
    })

    async function run(task) {
        if (signal.aborted || lock.current) return false
        // Keep the lock through readback and reconciliation, before React can render a disabled control.
        lock.current = true
        setWorking(true)
        try {
            return await task((request, options) => mutation.mutateAsync({ request, options }))
        } finally {
            lock.current = false
            if (!signal.aborted) setWorking(false)
        }
    }

    return { signal, working, isWorking, run }
}

export function definiteEventFailure(error) {
    return error instanceof Response && [400, 401, 403, 404, 409, 422].includes(error.status)
}

export async function readEventState(load, id, signal) {
    try {
        return { value: await load(id, { signal }) }
    } catch (error) {
        return { missing: error instanceof Response && error.status === 404 }
    }
}

export async function eventErrorMessage(error, fallback, setError) {
    const body = await readApiError(error)
    const detail = body?.detail
    if (!Array.isArray(detail) || !detail.length) return formatApiError(error, body, { fallback })

    // Backend field names differ from the editor's draft fields, especially for recurrence.
    const fields = {
        title: "title", description: "description", start_time: "time", duration_minutes: "duration",
        timezone: "timezone", reminders: "reminders", tags: "tags", interval: "interval", until: "until",
        target_day: "weekdays",
    }
    for (const issue of detail) {
        const field = Array.isArray(issue?.loc) && issue.loc.find(key => Object.hasOwn(fields, key))
        if (field) setError?.(fields[field], { type: "server", message: formatValidationIssue(issue) })
    }
    return formatApiError(error, body, { fallback })
}
