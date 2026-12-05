import { useLayoutEffect, useRef, useState } from "react"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { abandonFormAttempt, startFormAttempt, submitFormAttempt } from "@/api/formsApi"
import { refreshFormResults } from "@/hooks/useFormResults"
import { readFormResult } from "@/lib/formResults"
import { readStartedAttempt, testAnswers } from "@/lib/formTest"
import { toast } from "@/lib/toast"

const READY = { stage: "ready" }
const WRITE_TIMEOUT = 15_000
const ABANDON_TIMEOUT = 3_000
const mutationOptions = { retry: false, networkMode: "always", gcTime: 0 }

function requestSignal(signal) {
    return AbortSignal.any([signal, AbortSignal.timeout(WRITE_TIMEOUT)])
}

async function abandonWithin(formId, attemptId, signal) {
    const timeout = new AbortController()
    let timer
    // Bound the wait even if a 401 leaves the request awaiting session verification.
    const limit = new Promise(resolve => {
        timer = setTimeout(() => {
            timeout.abort()
            resolve(false)
        }, ABANDON_TIMEOUT)
    })
    try {
        const deletion = abandonFormAttempt(formId, attemptId, { signal: AbortSignal.any([signal, timeout.signal]) })
            .then(() => true, error => error instanceof Response && error.status === 404)
        return await Promise.race([deletion, limit])
    } finally {
        clearTimeout(timer)
    }
}

async function responseMessage(error, fallback) {
    const body = await error.json().catch(() => null)
    return typeof body?.detail === "string" ? body.detail : fallback
}

export function useTestAttempt(formId, session) {
    const queryClient = useQueryClient()
    const [scope] = useState(() => new AbortController())
    const [signal] = useState(() => AbortSignal.any([scope.signal, session.signal]))
    useLayoutEffect(() => () => scope.abort(), [scope])
    const [state, setState] = useState(READY)
    const flow = useRef(READY)
    const beginMutation = useMutation({
        ...mutationOptions,
        mutationFn: async () => {
            const sentAt = performance.now()
            const data = await startFormAttempt(formId, { signal: requestSignal(signal) })
            return readStartedAttempt(data, formId, sentAt, performance.now())
        },
    })
    const submitMutation = useMutation({
        ...mutationOptions,
        mutationFn: async ({ attemptId, answers }) => {
            const data = await submitFormAttempt(formId, attemptId, answers, { signal: requestSignal(signal) })
            return readFormResult(data, formId, attemptId)
        },
        onSuccess: () => { void refreshFormResults(queryClient, session, formId) },
    })
    const abandonMutation = useMutation({
        ...mutationOptions,
        mutationFn: attemptId => abandonWithin(formId, attemptId, signal),
    })

    function transition(next) {
        // The ref changes before React renders. Clicks, timer callbacks and logout share this guard.
        flow.current = next
        setState(next)
    }

    async function begin() {
        if (signal.aborted || !["ready", "ended"].includes(flow.current.stage)) return
        transition({ stage: "starting" })
        try {
            const started = await beginMutation.mutateAsync()
            if (!signal.aborted) transition({ stage: "active", ...started, selections: {} })
        } catch (error) {
            if (signal.aborted) return
            const messages = { 404: "This form is unavailable.", 409: "Add questions to this form before starting a test." }
            const message = messages[error?.status] ?? "Could not confirm the test start. Use Begin test to try again."
            transition({ stage: "ready", message })
        }
    }

    function select(questionId, optionId, checked) {
        const current = flow.current
        if (signal.aborted || current.stage !== "active") return
        if (current.deadlineAt !== null && performance.now() >= current.deadlineAt) {
            void submit("timer")
            return
        }
        const question = current.attempt.questions.find(item => item.id === questionId)
        const previous = current.selections[questionId] ?? []
        let next = []
        if (optionId !== null) {
            next = question.input_type === "multiple_choice"
                ? (checked ? [...new Set([...previous, optionId])] : previous.filter(id => id !== optionId))
                : (checked ? [optionId] : previous)
        }
        transition({ ...current, selections: { ...current.selections, [questionId]: next } })
    }

    async function submit(source) {
        const current = flow.current
        if (signal.aborted || current.stage !== (source === "retry" ? "uncertain" : "active")) return
        const attemptId = current.attempt.attempt_id
        const answers = source === "retry" ? current.answers : testAnswers(current.attempt.questions, current.selections)
        transition({ ...current, stage: "submitting", answers })
        try {
            const result = await submitMutation.mutateAsync({ attemptId, answers })
            if (!signal.aborted) transition({ stage: "complete", title: current.attempt.title, result })
        } catch (error) {
            if (signal.aborted) return
            const status = error instanceof Response ? error.status : null
            if ([400, 403, 404, 409, 410, 422].includes(status)) {
                const fallback = status === 410 ? "This test attempt has expired." : "This attempt could not be submitted."
                const message = await responseMessage(error, fallback)
                if (!signal.aborted) transition({ stage: "ended", message })
            } else {
                // Replay is safe even after expiry if the first request stored the result.
                transition({ ...current, stage: "uncertain", answers })
            }
        }
    }

    async function discard(stopCountdown) {
        const current = flow.current
        if (signal.aborted || !["active", "uncertain"].includes(current.stage)) return false
        // Disable submission and pause the timer before dispatching DELETE or awaiting any work.
        transition({ stage: "abandoning" })
        stopCountdown()
        if (current.stage === "active") {
            let deleted = false
            try {
                deleted = await abandonMutation.mutateAsync(current.attempt.attempt_id)
            } catch {
                // The backend's TTL still expires the temporary record.
            }
            if (signal.aborted) return false
            if (!deleted) toast.add({ title: "Could not confirm attempt deletion. It will expire automatically.", type: "error" })
        }
        transition(READY)
        return true
    }

    function restart() {
        if (!signal.aborted && flow.current.stage === "complete") {
            transition({ ...READY, title: flow.current.title })
        }
    }

    return { state, signal, getStage: () => flow.current.stage, begin, select, submit, discard, restart }
}
