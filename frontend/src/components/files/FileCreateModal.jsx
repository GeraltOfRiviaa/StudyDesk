import { apiErrorMessage } from "@/api/errors"
import { useTranslation } from "react-i18next"
import i18n from "../../i18n/index.js"
import { useId, useLayoutEffect, useRef, useState } from "react"
import { useForm } from "react-hook-form"
import { zodResolver } from "@hookform/resolvers/zod"
import { FileText, Upload } from "lucide-react"
import { ItemModalFooter } from "@/components/items/shared/ItemModalFooter"
import { ItemModalHeader } from "@/components/items/shared/ItemModalHeader"
import { ItemModalLayout } from "@/components/items/shared/ItemModalLayout"
import { ItemRelationsFields } from "@/components/items/shared/ItemRelationsFields"
import { Button } from "@/components/ui/button"
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import { useFileUpload } from "@/hooks/useFileUpload"
import { FILE_ACCEPT, formatFileSize, getFileSelection, replaceFilePreview, suggestFileTitle } from "@/lib/fileSelection"
import { toast } from "@/lib/toast"
import { CreateFileSchema } from "@/schemas"
import { reportTourAction } from "@/onboarding/tourActions"

const REJECTED_UPLOAD_STATUSES = new Set([400, 401, 403, 408, 409, 413, 415, 422, 429])

async function uploadErrorToast(error) {
    const detail = await apiErrorMessage(error)
    if (error instanceof Response && REJECTED_UPLOAD_STATUSES.has(error.status)) {
        return { title: i18n.t("files:uploadFailed"), description: detail, type: "error" }
    }

    return {
        title: i18n.t("files:uploadUnconfirmed"),
        description: [detail, i18n.t("files:checkLibrary")].filter(Boolean).join(" "),
        type: "error",
    }
}

export function FileCreateModal({ onClose, initialTagIds = [] }) {
    const { t } = useTranslation()
    const id = useId()
    const [selection, setSelection] = useState(null)
    const [dragging, setDragging] = useState(false)
    const picker = useRef(null)
    const titleEdited = useRef(false)
    const previewUrl = useRef(null)
    const { signal, isPending, isSubmitting, submit } = useFileUpload()
    const form = useForm({
        resolver: zodResolver(CreateFileSchema),
        defaultValues: { title: "", tags: initialTagIds, links: [] },
    })
    const title = form.register("title")
    const titleError = form.formState.errors.title

    useLayoutEffect(() => () => {
        previewUrl.current = replaceFilePreview(previewUrl.current)
    }, [])

    function selectFiles(files) {
        if (isSubmitting() || signal.aborted) return

        let next
        try {
            next = getFileSelection(Array.from(files))
        } catch (error) {
            toast.add({ title: error.message, type: "error" })
            return
        }

        previewUrl.current = replaceFilePreview(previewUrl.current, next.format === "PDF" ? null : next.file)
        setSelection({ ...next, preview: previewUrl.current })
        if (!titleEdited.current) {
            form.setValue("title", suggestFileTitle(next.file.name), { shouldValidate: form.formState.isSubmitted })
        }
    }

    function removeFile() {
        if (isSubmitting() || signal.aborted) return
        previewUrl.current = replaceFilePreview(previewUrl.current)
        setSelection(null)
        if (!titleEdited.current) form.setValue("title", "")
    }

    async function onSubmit(metadata) {
        if (signal.aborted || isSubmitting()) return
        if (!selection) {
            toast.add({ title: t("files:selectFile"), type: "error" })
            return
        }

        try {
            const result = await submit(selection.file, { ...metadata, links: form.getValues("links") })
            if (!result || signal.aborted) return
            reportTourAction("file-created", result.file)
            toast.add({ title: t("files:uploaded"), type: "success" })
            if (result.linksFailed) {
                toast.add({
                    title: t("files:linksSaveFailed"),
                    description: t("files:checkUpload"),
                    type: "error",
                })
            }
            onClose()
        } catch (error) {
            if (signal.aborted) return
            const message = await uploadErrorToast(error)
            if (!signal.aborted) toast.add(message)
        }
    }

    function showValidationError(errors) {
        if (!signal.aborted && !isSubmitting()) {
            toast.add({ title: t("files:checkDetails"), description: t(errors.title?.message ?? errors.tags?.message ?? "errors:invalidValue"), type: "error" })
        }
    }

    return (
        <form data-tour="file-create" onSubmit={event => form.handleSubmit(onSubmit, showValidationError)(event)} className="flex min-h-0 flex-1 flex-col" aria-busy={isPending}>
            <ItemModalLayout
                header={<ItemModalHeader title={t("files:uploadTitle")} />}
                footer={<ItemModalFooter
                    submitLabel={isPending ? <><Spinner aria-hidden="true" /> {t("files:uploading")}</> : t("files:upload")}
                    submitDisabled={isPending || !selection}
                    actions={<Button type="button" size="sm" variant="outline" onClick={onClose} disabled={isPending}>{t("shared:cancel")}</Button>}
                />}
            >
                <FieldGroup>
                    <Field>
                        <div
                            className={`rounded-lg border border-dashed p-4 ${dragging ? "border-ring bg-accent" : "border-border"}`}
                            onDragOver={event => {
                                if (!event.dataTransfer.types.includes("Files")) return
                                event.preventDefault()
                                event.dataTransfer.dropEffect = isSubmitting() ? "none" : "copy"
                                if (!isSubmitting()) setDragging(true)
                            }}
                            onDragLeave={event => {
                                if (!event.currentTarget.contains(event.relatedTarget)) setDragging(false)
                            }}
                            onDrop={event => {
                                event.preventDefault()
                                setDragging(false)
                                selectFiles(event.dataTransfer.files)
                            }}
                        >
                            <input
                                ref={picker}
                                type="file"
                                accept={FILE_ACCEPT}
                                className="hidden"
                                disabled={isPending}
                                onChange={event => {
                                    selectFiles(event.currentTarget.files)
                                    // Let the picker report the same file again after removal or rejection.
                                    event.currentTarget.value = ""
                                }}
                            />
                            {selection && (
                                <div className="mb-4 flex min-w-0 flex-col gap-3">
                                    {selection.preview ? (
                                        <img src={selection.preview} alt="" className="max-h-44 w-full rounded-md bg-muted object-contain" />
                                    ) : (
                                        <div className="grid h-24 place-items-center rounded-md bg-muted" role="img" aria-label={t("files:pdfPlaceholder")}>
                                            <FileText className="size-8 text-muted-foreground" aria-hidden="true" />
                                        </div>
                                    )}
                                    <div className="min-w-0">
                                        <p className="wrap-anywhere font-medium">{selection.file.name}</p>
                                        <p className="text-sm text-muted-foreground">
                                            {selection.format} · {formatFileSize(selection.file.size)}
                                        </p>
                                    </div>
                                </div>
                            )}
                            <div className="flex flex-wrap gap-2">
                                <Button
                                    type="button"
                                data-tour="file-picker"
                                    variant="outline"
                                    size="sm"
                                    disabled={isPending}
                                    aria-describedby={`${id}-formats`}
                                    onClick={() => { if (!isSubmitting()) picker.current?.click() }}
                                >
                                    <Upload aria-hidden="true" />
                                    {selection ? t("files:changeFile") : t("files:chooseFile")}
                                </Button>
                                {selection && <Button type="button" variant="ghost" size="sm" onClick={removeFile} disabled={isPending}>{t("files:remove")}</Button>}
                            </div>
                            <FieldDescription id={`${id}-formats`} className="mt-2">
                                {t("files:formats")}
                            </FieldDescription>
                        </div>
                    </Field>
                    <Field data-invalid={!!titleError}>
                        <FieldLabel htmlFor={`${id}-title`} className="text-lg">{t("library:title")}</FieldLabel>
                        <Input
                            {...title}
                            id={`${id}-title`}
                            aria-invalid={!!titleError}
                            disabled={isPending}
                            onChange={event => {
                                titleEdited.current = true
                                void title.onChange(event)
                            }}
                        />
                        {titleError && <FieldError errors={[titleError]} />}
                    </Field>
                    <ItemRelationsFields control={form.control} disabled={isPending} />
                </FieldGroup>
            </ItemModalLayout>
        </form>
    )
}
