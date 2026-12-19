import { useLayoutEffect, useRef } from "react"
import { useMutation } from "@tanstack/react-query"
import { uploadFile } from "@/api/filesApi"
import { syncItemLinks } from "@/api/linkApi"
import { useItemModal } from "@/context/ItemsModalContext"
import { useModalWork } from "@/hooks/useModalWork"

export const fileUploadDefaults = {
    retry: false,
    // Attempt a submission immediately, even offline, so it cannot replay after reconnect.
    networkMode: "always",
}

export function uploadWithLinks(file, { title, tags, links }, { signal, write }) {
    return write(async writeSignal => {
        writeSignal.throwIfAborted()
        const created = await uploadFile(file, { title, tags }, { signal: writeSignal })
        signal.throwIfAborted()
        if (typeof created?.id !== "string" || !created.id) throw new Error("Missing uploaded file ID")
        if (!links.length) return { file: created, linksFailed: false }

        try {
            await syncItemLinks("file", created.id, links, { signal, writeSignal })
            signal.throwIfAborted()
            return { file: created, linksFailed: false }
        } catch {
            // A failed link write does not undo the already confirmed upload.
            signal.throwIfAborted()
            return { file: created, linksFailed: true }
        }
    })
}

export async function submitFileUpload(pendingFile, mutate, file, values) {
    if (pendingFile.current) return null
    // Lock before React renders the pending state and keep binary data out of mutation variables.
    pendingFile.current = file
    try {
        return await mutate(values)
    } finally {
        pendingFile.current = null
    }
}

export function useFileUpload() {
    const { registerNavigationGuard } = useItemModal()
    const { signal, write } = useModalWork()
    const pendingFile = useRef(null)
    const { isPending, mutateAsync } = useMutation({
        ...fileUploadDefaults,
        mutationFn: values => uploadWithLinks(pendingFile.current, values, { signal, write }),
    })

    useLayoutEffect(() => registerNavigationGuard(() => !pendingFile.current), [registerNavigationGuard])

    return {
        signal,
        isPending,
        isSubmitting: () => !!pendingFile.current,
        submit: (file, values) => submitFileUpload(pendingFile, mutateAsync, file, values),
    }
}
