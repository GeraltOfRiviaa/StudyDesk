import { useEffect, useRef, useState } from "react"
import { downloadFileToBrowser, fileContentFailure, readFilePreview } from "@/lib/fileContent"
import { replaceFilePreview } from "@/lib/fileSelection"
import { toast } from "@/lib/toast"

export const fileContentMessages = {
    unavailable: "The file content is missing or corrupted.",
    temporary: "File content is temporarily unavailable.",
    session: "Your session could not be verified. Sign in again to access this file.",
    access: "You do not have access to this file content.",
    missing: "This file is no longer available.",
}

export function useFileContent(file, signal) {
    const { id, mime_type: mimeType } = file
    const [preview, setPreview] = useState({ status: "loading" })
    const [attempt, setAttempt] = useState(0)
    const [downloading, setDownloading] = useState(false)
    const downloadPending = useRef(false)
    const imageUrl = useRef(null)

    useEffect(() => {
        const controller = new AbortController()
        const readSignal = AbortSignal.any([controller.signal, signal])
        async function load() {
            try {
                const blob = await readFilePreview(id, mimeType, readSignal)
                // A response can complete just as the editor or its session closes.
                if (readSignal.aborted) return
                imageUrl.current = replaceFilePreview(imageUrl.current, blob)
                setPreview({ status: "ready", blob, url: imageUrl.current })
            } catch (error) {
                if (readSignal.aborted) return
                const status = await fileContentFailure(error)
                if (!readSignal.aborted) setPreview({ status })
            }
        }

        void load()
        return () => {
            controller.abort()
            imageUrl.current = replaceFilePreview(imageUrl.current)
        }
    }, [id, mimeType, signal, attempt])

    function retry() {
        if (signal.aborted || downloadPending.current || preview.status !== "temporary") return
        setPreview({ status: "loading" })
        setAttempt(previous => previous + 1)
    }

    async function download() {
        if (signal.aborted || downloadPending.current || !["ready", "temporary"].includes(preview.status)) return
        downloadPending.current = true
        setDownloading(true)
        try {
            await downloadFileToBrowser(file, preview.blob, signal)
        } catch (error) {
            if (signal.aborted) return
            const status = await fileContentFailure(error)
            if (signal.aborted) return
            if (status !== "temporary") setPreview({ status })
            toast.add({ title: "Could not download file", description: fileContentMessages[status], type: "error" })
        } finally {
            downloadPending.current = false
            if (!signal.aborted) setDownloading(false)
        }
    }

    return {
        preview, retry, download, downloading,
        imageFailed: () => {
            if (signal.aborted || preview.status !== "ready") return
            imageUrl.current = replaceFilePreview(imageUrl.current)
            setPreview({ status: "temporary", blob: preview.blob })
        },
    }
}
