import { useMutation } from "@tanstack/react-query"
import { useTranslation } from "react-i18next"
import { apiErrorMessage } from "@/api/errors"
import { uploadFile } from "@/api/filesApi"
import { fileUploadDefaults } from "@/hooks/useFileUpload"
import { useModalWork } from "@/hooks/useModalWork"
import { getFileSelection, suggestFileTitle } from "@/lib/fileSelection"
import { noteImageId, noteImageSource } from "@/lib/noteMarkdown"
import { toast } from "@/lib/toast"

export function useNoteImageUpload() {
    const { t } = useTranslation()
    const { signal, write } = useModalWork()
    const { mutateAsync, isPending } = useMutation({
        ...fileUploadDefaults,
        mutationFn: ({ file, title }) => write(writeSignal => uploadFile(file, { title }, { signal: writeSignal })),
    })

    async function upload(file) {
        try {
            const { format } = getFileSelection(file ? [file] : [])
            if (format === "PDF") throw new Error(t("library:markdownImageFormats"))
        } catch (error) {
            if (!signal.aborted) toast.add({ title: error.message, type: "error" })
            throw error
        }

        try {
            const title = suggestFileTitle(file.name) || t("library:markdownImageTitle")
            const created = await mutateAsync({ file, title })
            signal.throwIfAborted()
            const source = noteImageSource(created?.id)
            if (!noteImageId(source)) throw new Error("Missing uploaded image ID")
            return source
        } catch (error) {
            const description = await apiErrorMessage(error, { fallback: t("files:checkLibrary") })
            if (!signal.aborted) toast.add({ title: t("files:uploadFailed"), description, type: "error" })
            throw error
        }
    }

    return { upload, isPending }
}
