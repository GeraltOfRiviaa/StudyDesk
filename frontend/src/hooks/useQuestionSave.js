import { useRef, useState } from "react"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { formatApiError, readApiError } from "@/api/errors"
import { getForm, replaceFormQuestions } from "@/api/formsApi"
import { formKey } from "@/hooks/useFormManagement"
import { refreshFormResults } from "@/hooks/useFormResults"
import { refreshAccountQueries } from "@/lib/accountQueries"
import { MAX_ENTRY_ID, sameQuestions, validateQuestions } from "@/lib/questionBuilder"

export async function readQuestionForm(id, { signal } = {}) {
    const form = await getForm(id, { signal })
    return requireQuestionForm(form, id)
}

function requireQuestionForm(form, id) {
    if (form?.id !== id || !Number.isInteger(form.questions_version) ||
        form.questions_version < 1 || form.questions_version > MAX_ENTRY_ID ||
        !Array.isArray(form.questions) || validateQuestions(form.questions)) {
        throw new Error("Invalid form question response")
    }
    return form
}

export async function checkQuestionSave(id, request, base, signal) {
    try {
        const form = await readQuestionForm(id, { signal })
        if (sameQuestions(form.questions, request.questions)) return { kind: "cleanup", form }
        if (form.questions_version === request.expected_questions_version && sameQuestions(form.questions, base.questions)) {
            return { kind: "retry", form }
        }
        return { kind: "stale", form }
    } catch (error) {
        signal.throwIfAborted()
        return { kind: error instanceof Response && error.status === 404 ? "missing" : "unknown" }
    }
}

export async function saveQuestions(id, request, base, { readSignal, writeSignal }) {
    try {
        // The account owns a dispatched write. The page owns its readbacks and UI feedback.
        readSignal.throwIfAborted()
        const form = requireQuestionForm(await replaceFormQuestions(id, request, { signal: writeSignal }), id)
        if (!sameQuestions(form.questions, request.questions) || form.questions_version < request.expected_questions_version) {
            throw new Error("Unexpected saved questions")
        }
        return { kind: "saved", form }
    } catch (error) {
        readSignal.throwIfAborted()
        if (error instanceof Response && [400, 401, 403, 404, 409, 422, 429].includes(error.status)) {
            const payload = await readApiError(error)
            const detail = payload?.detail
            if (error.status === 409 && detail?.confirmation_required === true && !request.confirm) {
                return { kind: "confirm", count: detail.result_count }
            }
            if (error.status === 409 && (Number.isInteger(detail?.questions_version) || Number.isInteger(detail?.results_revision))) {
                return { kind: "stale" }
            }
            if (error.status === 404) return { kind: "missing" }
            const message = formatApiError(error, payload, { fallback: "" }) || undefined
            return { kind: "rejected", message }
        }
        // A failed HTTP response can arrive after CP5 commits the revision and before cleanup finishes.
        return { ...await checkQuestionSave(id, request, base, readSignal), uncertain: true }
    }
}

export function useQuestionSave(id, session, readSignal) {
    const queryClient = useQueryClient()
    const locked = useRef(false)
    const [working, setWorking] = useState(false)
    const { mutateAsync } = useMutation({
        retry: false,
        networkMode: "always",
        mutationFn: ({ request, base }) => saveQuestions(id, request, base, { readSignal, writeSignal: session.signal }),
    })

    async function run(task) {
        if (readSignal.aborted || locked.current) return null
        locked.current = true
        setWorking(true)
        try {
            const result = await task()
            if (result.uncertain || ["saved", "missing", "stale"].includes(result.kind)) {
                void refreshFormResults(queryClient, session, id)
            }
            if (readSignal.aborted) return null
            const queryKey = formKey(session.userId, id, "detail")
            if (result.form) {
                // A background GET that started before the write must not overwrite this verified response.
                await queryClient.cancelQueries({ queryKey, exact: true })
                if (readSignal.aborted) return null
                queryClient.setQueryData(queryKey, result.form)
            }
            if (result.form || result.uncertain || result.kind === "missing" || result.kind === "stale") {
                if (!result.form) void queryClient.invalidateQueries({
                    queryKey, exact: true, refetchType: "none",
                })
                void refreshAccountQueries(queryClient, session, { tags: false })
            }
            return result
        } catch {
            return readSignal.aborted ? null : { kind: "unavailable" }
        } finally {
            locked.current = false
            if (!readSignal.aborted) setWorking(false)
        }
    }

    return {
        working,
        save: (request, base) => run(() => mutateAsync({ request, base })),
        check: (request, base) => run(async () => ({
            ...await checkQuestionSave(id, request, base, readSignal), uncertain: true,
        })),
        reload: () => run(async () => ({ kind: "loaded", form: await readQuestionForm(id, { signal: readSignal }) })),
    }
}
