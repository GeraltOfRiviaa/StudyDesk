import { useId, useState } from "react"
import { useInfiniteQuery } from "@tanstack/react-query"
import { useTranslation } from "react-i18next"
import { closeImageDialog$, imageDialogState$, imageUploadState$, saveImage$, useCellValue, usePublisher } from "@mdxeditor/editor"
import { fetchFiles } from "@/api/filesApi"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { useDebounce } from "@/hooks/useDebounce"
import { libraryPageOptions } from "@/hooks/useLibrary"
import { useUser } from "@/context/AuthContext"
import { isNoteImageType, noteImageSource } from "@/lib/noteMarkdown"
import { NoteImage } from "./NoteImage"

function ImageChoices() {
    const { t } = useTranslation()
    const { session } = useUser()
    const uploadId = useId()
    const [query, setQuery] = useState("")
    const term = useDebounce(query.trim())
    const save = usePublisher(saveImage$)
    const uploading = useCellValue(imageUploadState$) === "uploading"
    const page = useInfiniteQuery(libraryPageOptions(
        ["library", session?.userId, "image-picker", term],
        ({ signal, ...params }) => fetchFiles({ ...params, signal: AbortSignal.any([signal, session.signal]) }),
        { q: term, limit: 30 }, !!session,
    ))
    const items = [...new Map(page.data?.pages.flatMap(({ items }) => items
        .filter(item => isNoteImageType(item.mime_type)).map(item => [item.id, item]))).values()]

    return (
        <>
            <Input value={query} onChange={event => setQuery(event.target.value)} maxLength={150}
                aria-label={t("library:markdownImageSearch")} placeholder={t("library:markdownImageSearch")} />
            <div className="min-h-0 overflow-y-auto" aria-busy={page.isFetching || uploading}>
                {items.map(item => (
                    <Button key={item.id} type="button" variant="ghost" disabled={uploading}
                        onClick={() => save({ src: noteImageSource(item.id), altText: item.title })}
                        aria-label={item.title}
                        className="h-auto w-full min-w-0 justify-start gap-3 p-2 text-left">
                        <NoteImage id={item.id} thumbnail />
                        <span className="min-w-0 truncate">{item.title}</span>
                    </Button>
                ))}
                {page.isPending && <p role="status">{t("shared:loading")}</p>}
                {page.isError && <p role="alert">{t("library:markdownImageLoadFailed")}</p>}
                {!items.length && page.isSuccess && !page.hasNextPage && <p>{t("library:markdownImageEmpty")}</p>}
                {page.hasNextPage && <Button type="button" variant="outline" disabled={page.isFetching}
                    onClick={() => void page.fetchNextPage({ cancelRefetch: false })}>{t("library:markdownImageMore")}</Button>}
                {page.isError && !page.hasNextPage && <Button type="button" variant="outline" disabled={page.isFetching}
                    onClick={() => void page.refetch()}>{t("shared:retry")}</Button>}
            </div>
            <div>
                <label htmlFor={uploadId} className="mb-1 block font-medium">{t("library:markdownImageUpload")}</label>
                <Input type="file" id={uploadId} accept=".png,.jpg,.jpeg" disabled={uploading}
                    onClick={event => { event.currentTarget.value = "" }}
                    onChange={event => {
                        const files = event.currentTarget.files
                        if (files.length) save({ file: files, altText: files[0].name })
                    }} />
                {uploading && <p role="status">{t("library:markdownImageUploading")}</p>}
            </div>
        </>
    )
}

export function NoteImageDialog() {
    const { t } = useTranslation("library")
    const open = useCellValue(imageDialogState$).type === "new"
    const close = usePublisher(closeImageDialog$)

    return (
        <Dialog open={open} onOpenChange={next => { if (!next) close() }}>
            <DialogContent className="flex max-h-[85dvh] flex-col gap-3">
                <DialogHeader>
                    <DialogTitle>{t("markdownImageInsert")}</DialogTitle>
                    <DialogDescription>{t("markdownImageFormats")}</DialogDescription>
                </DialogHeader>
                {open && <ImageChoices />}
            </DialogContent>
        </Dialog>
    )
}
