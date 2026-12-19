import { formatDate } from "@/i18n/regional"
import { reportTourAction } from "@/onboarding/tourActions"
import { useTranslation } from "react-i18next"
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react"
import { useForm, useWatch } from "react-hook-form"
import { zodResolver } from "@hookform/resolvers/zod"
import { Download, ExternalLink, FileText } from "lucide-react"
import { filePreviewUrl } from "@/api/filesApi"
import { getItemLinks } from "@/api/linkApi"
import { FileImageViewer } from "@/components/files/FileImageViewer"
import { ItemModalFooter } from "@/components/items/shared/ItemModalFooter"
import { ItemModalHeader } from "@/components/items/shared/ItemModalHeader"
import { ItemModalLayout } from "@/components/items/shared/ItemModalLayout"
import { ItemRelationsFields } from "@/components/items/shared/ItemRelationsFields"
import { ItemViewModeSwitch } from "@/components/items/shared/ItemViewModeSwitch"
import { Button } from "@/components/ui/button"
import { buttonVariants } from "@/components/ui/button-variants"
import { Field, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import { useItemModal } from "@/context/ItemsModalContext"
import { fileContentMessages, useFileContent } from "@/hooks/useFileContent"
import { useFileManagement } from "@/hooks/useFileManagement"
import { useItemViewMode } from "@/hooks/useItemViewMode"
import { useTagLookup } from "@/hooks/useTagLookup"
import { fileFormat, formatFileSize } from "@/lib/fileSelection"
import { toast } from "@/lib/toast"
import { CreateFileSchema } from "@/schemas"

const linkKey = link => `${link.item_type}:${link.item_id}`

function FilePreview({ file, content, disabled }) {
    const { t } = useTranslation()
    const { preview, downloading, download, retry, imageFailed } = content
    const canOpen = preview.status === "ready"
    const canDownload = canOpen || preview.status === "temporary"
    const isPdf = file.mime_type === "application/pdf"
    const message = fileContentMessages[preview.status] ? t(fileContentMessages[preview.status]) : null

    return (
        <section data-tour="file-preview" aria-label={t("files:preview")} className="space-y-3">
            <div className="grid min-h-32 place-items-center rounded-lg border bg-muted/40 p-3">
                {canOpen && !isPdf ? (
                    <img src={preview.url} alt={file.filename} onError={imageFailed} className="max-h-56 w-full object-contain" />
                ) : (
                    <div className="flex flex-col items-center gap-2 text-center text-sm text-muted-foreground">
                        {preview.status === "loading" ? <Spinner aria-label={t("files:checkingContent")} /> : <FileText className="size-8" aria-hidden="true" />}
                        {message && <p role="status">{message}</p>}
                        {isPdf && canOpen && <p>{t("files:pdfDocument")}</p>}
                        {preview.status === "temporary" && (
                            <Button type="button" variant="outline" size="sm" onClick={retry} disabled={disabled || downloading}>{t("files:retryPreview")}</Button>
                        )}
                    </div>
                )}
            </div>
            <div className="flex flex-wrap gap-2">
                {canOpen && !isPdf ? (
                    <FileImageViewer url={preview.url} filename={file.filename} onDownload={download} downloading={downloading} disabled={disabled} />
                ) : canOpen && !disabled ? (
                    <a
                        data-slot="button"
                        className={buttonVariants({ variant: "outline", size: "sm" })}
                        href={filePreviewUrl(file.id)}
                        target="_blank"
                        rel="noopener noreferrer"
                    >
                        <ExternalLink aria-hidden="true" />
                        {t("files:openPreview")}
                    </a>
                ) : (
                    <Button type="button" variant="outline" size="sm" disabled>{t("files:openPreview")}</Button>
                )}
                <Button type="button" variant="outline" size="sm" onClick={download} disabled={!canDownload || downloading || disabled}>
                    {downloading ? <Spinner aria-hidden="true" /> : <Download aria-hidden="true" />}
                    {t("files:download")}
                </Button>
            </div>
        </section>
    )
}

export function FileUpdateModal({ file, onUpdated, onClose }) {
    const { t } = useTranslation()
    const id = useId()
    const { registerNavigationGuard } = useItemModal()
    const { signal, isWorking, saving, deleting, save, remove } = useFileManagement(file.id)
    const content = useFileContent(file, signal)
    const [linksStatus, setLinksStatus] = useState("loading")
    const [linkAttempt, setLinkAttempt] = useState(0)
    const allowClose = useRef(false)
    const working = saving || deleting
    const { register, control, handleSubmit, reset, resetField, setValue, getValues, formState } = useForm({
        resolver: zodResolver(CreateFileSchema),
        defaultValues: { title: file.title, tags: file.tags, links: [] },
    })
    const { dirtyFields, isDirty, isSubmitting, errors } = formState
    const selectedTags = useWatch({ control, name: "tags" }) ?? []
    const selectedLinks = useWatch({ control, name: "links" }) ?? []
    const tags = useTagLookup(selectedTags)
    const { viewMode, onViewModeChange, canDiscardDraft } = useItemViewMode({
        itemType: "file", isDirty, resetDraft: reset, isBlocked: () => isSubmitting || isWorking(),
    })

    useLayoutEffect(() => registerNavigationGuard(() =>
        !isWorking() && (allowClose.current || canDiscardDraft())
    ), [registerNavigationGuard, isWorking, canDiscardDraft])

    useEffect(() => {
        const controller = new AbortController()
        const readSignal = AbortSignal.any([controller.signal, signal])
        getItemLinks("file", file.id, { signal: readSignal })
            .then(links => {
                if (readSignal.aborted) return
                // In View the selector is unmounted, but resetField requires a registered field.
                register("links")
                // Update only the link baseline so a late response preserves title and tag edits.
                resetField("links", { defaultValue: links })
                setLinksStatus("ready")
            })
            .catch(() => {
                if (!readSignal.aborted) setLinksStatus("error")
            })
        return () => controller.abort()
    }, [file.id, linkAttempt, register, resetField, signal])

    function reconcile(result, draft, keep) {
        if (result.file) {
            onUpdated(result.file)
            for (const field of ["title", "tags"]) {
                resetField(field, { defaultValue: result.file[field] })
                if (keep[field]) setValue(field, draft[field], { shouldDirty: true })
            }
        }
        if (result.links) {
            resetField("links", { defaultValue: result.links })
            setLinksStatus("ready")
            const confirmed = new Set(result.links.map(linkKey))
            if (keep.links && (confirmed.size !== draft.links.length || draft.links.some(link => !confirmed.has(linkKey(link))))) {
                setValue("links", draft.links, { shouldDirty: true })
            }
        }
    }

    async function onSubmit(fields) {
        if (viewMode || signal.aborted || isWorking()) return
        const metadata = {}
        if (dirtyFields.title) metadata.title = fields.title
        if (dirtyFields.tags) metadata.tags = fields.tags
        const draft = getValues()
        const links = linksStatus === "ready" && dirtyFields.links ? draft.links : undefined
        if (!Object.keys(metadata).length && links === undefined) return

        try {
            const result = await save({ metadata: Object.keys(metadata).length ? metadata : undefined, links })
            if (!result || signal.aborted) return
            if (result.saved) {
                if (result.file) onUpdated(result.file)
                toast.add({ title: t("files:updated"), type: "success" })
                allowClose.current = true
                reportTourAction("file-saved", { id: file.id, tags: fields.tags, links: draft.links })
                onClose()
                return
            }

            reconcile(result, draft, {
                title: !result.metadataSaved && dirtyFields.title,
                tags: !result.metadataSaved && dirtyFields.tags,
                links: dirtyFields.links,
            })
            toast.add({
                title: result.metadataSaved ? t("files:partialLinkSave")
                    : result.stage === "links" ? t("files:linksUnconfirmed") : t("files:updateUnconfirmed"),
                description: t("files:reviewChanges"),
                type: "error",
            })
        } catch {
            if (!signal.aborted) toast.add({ title: t("files:updateUnconfirmed"), type: "error" })
        }
    }

    async function onDelete() {
        if (viewMode || signal.aborted || isWorking() || !window.confirm(t("files:confirmDelete", { filename: file.filename }))) return
        const draft = getValues()
        const keep = { ...dirtyFields }
        try {
            const result = await remove()
            if (!result || signal.aborted) return
            if (!result.deleted) {
                reconcile(result, draft, keep)
                return
            }
            allowClose.current = true
            onClose()
        } catch {
            // Session teardown stops further reads or feedback. The delete helper handles failures.
        }
    }

    const linkStatus = linksStatus === "loading" ? <p role="status">{t("files:loadingLinks")}</p> : linksStatus === "error" && (
        <div className="flex flex-wrap items-center gap-2">
            <span role="alert">{t("files:loadLinksFailed")}</span>
            <Button type="button" variant="outline" size="sm" disabled={working} onClick={() => {
                setLinksStatus("loading")
                setLinkAttempt(previous => previous + 1)
            }}>{t("files:retryLinks")}</Button>
        </div>
    )

    return (
        <form onSubmit={event => handleSubmit(onSubmit)(event)} className="flex min-h-0 flex-1 flex-col" aria-busy={working}>
            <ItemModalLayout
                header={<ItemModalHeader
                    title={file.title}
                    tags={tags}
                    links={selectedLinks}
                    titleClassName="text-2xl"
                    badgesClassName="max-h-[min(6rem,18dvh)] overflow-y-auto"
                >
                    <ItemViewModeSwitch name="file-view-mode" viewMode={viewMode} onViewModeChange={onViewModeChange}
                        disabled={working || isSubmitting} />
                </ItemModalHeader>}
                footer={<ItemModalFooter
                    viewMode={viewMode}
                    submitLabel={saving ? t("files:saving") : t("library:saveChanges")}
                    submitDisabled={working || !isDirty}
                    onDelete={onDelete}
                    deleteDisabled={working}
                />}
            >
                <FieldGroup>
                    {!viewMode && (
                        <Field data-invalid={!!errors.title}>
                            <FieldLabel htmlFor={`${id}-title`} className="text-lg">{t("library:title")}</FieldLabel>
                            <Input {...register("title")} id={`${id}-title`} aria-invalid={!!errors.title} disabled={working} />
                            {errors.title && <FieldError errors={[errors.title]} />}
                        </Field>
                    )}
                    <FilePreview file={file} content={content} disabled={working} />
                    <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
                        <div className="min-w-0"><dt className="text-muted-foreground">{t("files:filename")}</dt><dd className="wrap-anywhere">{file.filename}</dd></div>
                        <div><dt className="text-muted-foreground">{t("files:uploadedAt")}</dt><dd><time dateTime={file.created_at}>{formatDate(file.created_at)}</time></dd></div>
                        <div><dt className="text-muted-foreground">{t("files:size")}</dt><dd>{formatFileSize(file.size)}</dd></div>
                        <div><dt className="text-muted-foreground">{t("files:format")}</dt><dd>{fileFormat(file.mime_type)}</dd></div>
                    </dl>
                </FieldGroup>
                {viewMode ? linkStatus : (
                    <div className="grid gap-4" data-tour="file-relations"><ItemRelationsFields
                        control={control}
                        sourceType="file"
                        sourceId={file.id}
                        disabled={working}
                        linksDisabled={linksStatus !== "ready"}
                        linksStatus={linkStatus}
                    /></div>
                )}
            </ItemModalLayout>
        </form>
    )
}
