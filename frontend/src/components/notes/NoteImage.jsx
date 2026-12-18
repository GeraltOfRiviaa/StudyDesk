import { useCallback, useState } from "react"
import { useTranslation } from "react-i18next"
import { useNoteImage } from "@/hooks/useNoteImage"

export function NoteImage({ id, alt = "", title, thumbnail = false }) {
    const { t } = useTranslation("library")
    const { data: blob, isPending, isError } = useNoteImage(id)
    const [failed, setFailed] = useState(null)

    const attach = useCallback(node => {
        if (!node || !blob) return
        const url = URL.createObjectURL(blob)
        // The URL belongs to this image element, while React Query owns the shared bytes.
        node.src = url
        return () => URL.revokeObjectURL(url)
    }, [blob])

    if (id && !isError && blob && failed !== blob) {
        return <img ref={attach} alt={alt} title={title} onError={() => setFailed(blob)}
            className={thumbnail ? "m-0 size-10 shrink-0 rounded object-contain" : "note-image"} />
    }

    const label = id && isPending ? t("markdownImageLoading") : alt
        ? t("markdownImageNamedUnavailable", { name: alt }) : t("markdownImageUnavailable")
    return <span className="inline-block max-w-full rounded border px-2 py-1 text-xs text-muted-foreground" role="img" aria-label={label}>{label}</span>
}
