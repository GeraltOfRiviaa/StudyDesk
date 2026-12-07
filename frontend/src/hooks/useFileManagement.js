import { useCallback, useRef } from "react"
import { useMutation } from "@tanstack/react-query"
import { getFile, updateFile } from "@/api/filesApi"
import { getItemLinks, syncItemLinks } from "@/api/linkApi"
import { useModalWork } from "@/hooks/useModalWork"
import { deleteWithToast } from "@/utils/deleteWithToast"

const mutationOptions = { retry: false, networkMode: "always" }

export async function readFileEditor(id, signal) {
    signal.throwIfAborted()
    const [file, links] = await Promise.allSettled([getFile(id, { signal }), getItemLinks("file", id, { signal })])
    signal.throwIfAborted()
    return {
        file: file.status === "fulfilled" ? file.value : undefined,
        links: links.status === "fulfilled" ? links.value : undefined,
    }
}

export function saveFileChanges(id, { metadata, links }, { signal, write }) {
    return write(async writeSignal => {
        writeSignal.throwIfAborted()
        let savedFile
        let stage = "metadata"
        try {
            if (metadata) savedFile = await updateFile(id, metadata, { signal: writeSignal })
            signal.throwIfAborted()
            stage = "links"
            if (links) await syncItemLinks("file", id, links, { signal, writeSignal })
            signal.throwIfAborted()
            return { saved: true, file: savedFile }
        } catch {
            // Some changes may already be committed. Read back both parts while the editor is active.
            const latest = await readFileEditor(id, signal)
            return { ...latest, saved: false, stage, file: latest.file ?? savedFile, metadataSaved: !!savedFile }
        }
    })
}

export function deleteManagedFile(id, { signal, write }) {
    return write(async writeSignal => {
        try {
            await deleteWithToast("file", id, { signal: writeSignal, modalSignal: signal })
            signal.throwIfAborted()
            return { deleted: true }
        } catch {
            // A temporarily hidden File may still be deletable while its cleanup is pending.
            return { ...await readFileEditor(id, signal), deleted: false }
        }
    }, { containers: true })
}

export function useFileManagement(id) {
    const { signal, write } = useModalWork()
    const pending = useRef(false)
    const isWorking = useCallback(() => pending.current, [])
    const save = useMutation({ ...mutationOptions, mutationFn: changes => saveFileChanges(id, changes, { signal, write }) })
    const deletion = useMutation({ ...mutationOptions, mutationFn: () => deleteManagedFile(id, { signal, write }) })

    async function run(mutate, values) {
        if (pending.current || signal.aborted) return null
        // Take the lock before React renders the disabled buttons. Save and Delete share it.
        pending.current = true
        try {
            return await mutate(values)
        } finally {
            pending.current = false
        }
    }

    return {
        signal, isWorking, saving: save.isPending, deleting: deletion.isPending,
        save: changes => run(save.mutateAsync, changes),
        remove: () => run(deletion.mutateAsync),
    }
}
