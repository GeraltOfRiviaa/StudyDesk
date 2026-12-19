import { useRef } from "react"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { useUser } from "@/context/AuthContext"
import { createFormWithLinks, definiteCreateFailure, formKey } from "@/hooks/useFormManagement"
import { useModalWork } from "@/hooks/useModalWork"
import { checkQuestionSave, saveQuestions } from "@/hooks/useQuestionSave"
import { questionPayload } from "@/lib/questionBuilder"

export function useGiftImport() {
    const { signal, write } = useModalWork()
    const { session } = useUser()
    const queryClient = useQueryClient()
    const locked = useRef(false)
    const target = useRef(null)
    const { isPending, mutateAsync } = useMutation({
        retry: false,
        networkMode: "always",
        async mutationFn({ metadata, questions }) {
            if (!target.current) {
                try {
                    const { id } = await createFormWithLinks(metadata, [], { signal, write })
                    target.current = { id, attempted: false }
                } catch (error) {
                    return { kind: definiteCreateFailure(error) ? "createFailed" : "createUnconfirmed" }
                }
            }
            const { id, attempted } = target.current
            const request = { expected_questions_version: 1, questions: questionPayload(questions) }
            const base = { questions: [] }
            return write(async writeSignal => {
                if (attempted) {
                    // Read back the known quiz before retrying. Never replace changed questions.
                    const current = await checkQuestionSave(id, request, base, signal)
                    if (current.kind !== "retry") return { id, ...current }
                }
                target.current.attempted = true
                return { id, ...await saveQuestions(id, request, base, { readSignal: signal, writeSignal }) }
            })
        },
    })

    return {
        signal,
        pending: isPending,
        isWorking: () => locked.current,
        async save(values) {
            if (locked.current || signal.aborted) return null
            locked.current = true
            try {
                const result = await mutateAsync(values)
                if (signal.aborted) return null
                if (result.form) {
                    const queryKey = formKey(session.userId, result.id, "detail")
                    await queryClient.cancelQueries({ queryKey, exact: true })
                    if (signal.aborted) return null
                    queryClient.setQueryData(queryKey, result.form)
                }
                return result
            } catch {
                return signal.aborted ? null : { kind: "unknown", id: target.current?.id }
            } finally {
                locked.current = false
            }
        },
    }
}
