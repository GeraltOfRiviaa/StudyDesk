import { useCallback, useRef } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { createForm, deleteForm, getForm, updateForm } from "@/api/formsApi"
import { getItemLinks, syncItemLinks } from "@/api/linkApi"
import { useUser } from "@/context/AuthContext"
import { useItemModal } from "@/context/ItemsModalContext"
import { useModalWork } from "@/hooks/useModalWork"

const mutationOptions = { retry: false, networkMode: "always" }
export const formKey = (userId, id, part) => ["forms", userId, id, part]
const getFormLinks = (id, options) => getItemLinks("form", id, options)

function useFormQuery(id, part, load, viewSignal) {
    const { session } = useUser()
    const { activeItem } = useItemModal()
    const scope = viewSignal ?? activeItem?.signal ?? session.signal
    return useQuery({
        queryKey: formKey(session.userId, id, part),
        queryFn: ({ signal }) => load(id, { signal: AbortSignal.any([signal, session.signal, scope]) }),
        retry: false,
        refetchOnMount: "always",
        // Opening an editor should read changes made elsewhere in the Library.
        gcTime: 0,
    })
}

export function useFormDetail(id, { signal, load = getForm } = {}) {
    return useFormQuery(id, "detail", load, signal)
}

export function useFormLinks(id) {
    return useFormQuery(id, "links", getFormLinks)
}

export function definiteCreateFailure(error) {
    return error instanceof Response && [400, 401, 403, 422].includes(error.status)
}

export function createFormWithLinks(metadata, links, { signal, write }) {
    return write(async writeSignal => {
        const { inserted_id: id } = await createForm(metadata, { signal: writeSignal })
        signal.throwIfAborted()
        if (typeof id !== "string" || !/^[a-f\d]{24}$/i.test(id)) throw new Error("Missing created form ID")
        if (!links.length) return { id, linksSaved: true }
        try {
            await syncItemLinks("form", id, links, { signal, writeSignal })
        } catch {
            signal.throwIfAborted()
            return { id, linksSaved: false }
        }
        return { id, linksSaved: true }
    })
}

async function readBack(load, id, signal) {
    signal.throwIfAborted()
    try {
        return { value: await load(id, { signal }) }
    } catch (error) {
        signal.throwIfAborted()
        return { missing: error instanceof Response && error.status === 404 }
    }
}

export function saveFormChanges(id, { metadata, links }, { signal, write }) {
    return write(async writeSignal => {
        let form
        if (metadata) {
            try {
                form = await updateForm(id, metadata, { signal: writeSignal })
            } catch {
                const current = await readBack(getForm, id, signal)
                return { saved: false, stage: "metadata", form: current.value }
            }
        }
        signal.throwIfAborted()
        if (links) {
            try {
                await syncItemLinks("form", id, links, { signal, writeSignal })
            } catch {
                const current = await readBack(getFormLinks, id, signal)
                return { saved: false, stage: "links", form, links: current.value }
            }
        }
        signal.throwIfAborted()
        return { saved: true, form }
    })
}

export function removeManagedForm(id, { signal, write }) {
    return write(async writeSignal => {
        try {
            await deleteForm(id, { signal: writeSignal })
            return { deleted: true }
        } catch (error) {
            signal.throwIfAborted()
            if (error instanceof Response && error.status === 404) return { missing: true }
            const current = await readBack(getForm, id, signal)
            const links = current.value && (await readBack(getFormLinks, id, signal)).value
            return { form: current.value, missing: current.missing, links }
        }
    }, { containers: true })
}

function useFormWriteLock(signal) {
    const pending = useRef(false)
    const isWorking = useCallback(() => pending.current, [])

    async function run(mutate, values) {
        if (signal.aborted || pending.current) return null
        // Block repeat clicks before React renders the mutation's pending state.
        pending.current = true
        try {
            return await mutate(values)
        } finally {
            pending.current = false
        }
    }

    return { isWorking, run }
}

export function useFormCreation() {
    const { signal, write } = useModalWork()
    const { isWorking, run } = useFormWriteLock(signal)
    const create = useMutation({
        ...mutationOptions,
        mutationFn: ({ metadata, links }) => createFormWithLinks(metadata, links, { signal, write }),
    })
    return { signal, isWorking, creating: create.isPending, create: values => run(create.mutateAsync, values) }
}

export function useFormManagement(id) {
    const { session } = useUser()
    const queryClient = useQueryClient()
    const { signal, write } = useModalWork()
    const { isWorking, run } = useFormWriteLock(signal)
    const update = useMutation({
        ...mutationOptions,
        mutationFn: changes => saveFormChanges(id, changes, { signal, write }),
    })
    const deletion = useMutation({
        ...mutationOptions,
        mutationFn: () => removeManagedForm(id, { signal, write }),
    })

    function refresh(result) {
        if (!result || signal.aborted) return result
        for (const part of ["detail", "links"]) {
            const key = formKey(session.userId, id, part)
            const data = part === "detail" ? result.form : result.links
            if (data) queryClient.setQueryData(key, data)
            else void queryClient.invalidateQueries({ queryKey: key, exact: true, refetchType: "none" })
        }
        return result
    }

    return {
        signal, isWorking, saving: update.isPending, deleting: deletion.isPending,
        save: async changes => refresh(await run(update.mutateAsync, changes)),
        remove: async () => refresh(await run(deletion.mutateAsync)),
    }
}
