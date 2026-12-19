import { checkPdfPreview, downloadFile, fetchFilePreview } from "@/api/filesApi"
import { downloadBlob } from "./downloadBlob.js"

export async function fileContentFailure(error) {
    if (error instanceof Response) {
        if (error.status === 401) return "session"
        if (error.status === 403) return "access"
        if (error.status === 404) return "missing"
        if (error.status === 409) {
            const body = await error.clone().json().catch(() => null)
            if (body?.detail?.code === "file_content_unavailable") return "unavailable"
        }
    }
    return "temporary"
}

export async function readFilePreview(id, mimeType, signal) {
    if (mimeType === "application/pdf") {
        await checkPdfPreview(id, { signal })
        return null
    }
    const blob = await fetchFilePreview(id, { signal })
    if (blob.type !== mimeType) throw new Error("Unexpected image preview content type")
    return blob
}

export async function downloadFileToBrowser(file, previewBlob, signal) {
    signal.throwIfAborted()
    const blob = previewBlob ?? await downloadFile(file.id, { signal })
    signal.throwIfAborted()
    if (blob.type !== file.mime_type) throw new Error("Unexpected download content type")
    downloadBlob(blob, file.filename)
}
