import { useId, useLayoutEffect, useRef, useState } from "react"
import { useLocation, useNavigate } from "react-router-dom"
import { useForm, useWatch } from "react-hook-form"
import { zodResolver } from "@hookform/resolvers/zod"
import { FormMetadataFields } from "@/components/forms/FormMetadataFields"
import { ItemDetailsState } from "@/components/items/shared/ItemDetailsState"
import { ItemModalFooter } from "@/components/items/shared/ItemModalFooter"
import { ItemModalHeader } from "@/components/items/shared/ItemModalHeader"
import { ItemModalLayout } from "@/components/items/shared/ItemModalLayout"
import { ItemRelationsFields } from "@/components/items/shared/ItemRelationsFields"
import { Button } from "@/components/ui/button"
import { FieldGroup } from "@/components/ui/field"
import { useItemModal } from "@/context/ItemsModalContext"
import { useFormDetail, useFormLinks, useFormManagement } from "@/hooks/useFormManagement"
import { useTagLookup } from "@/hooks/useTagLookup"
import { formDefaults, FormMetadataSchema, metadataPatch, rebaseFormLinks, sameFormLinks } from "@/lib/formMetadata"
import { toast } from "@/lib/toast"

const metadataFields = {
    title: "title", description: "description", minutes: "time_to_finish", seconds: "time_to_finish", tags: "tags",
}

function FormEditor({ detail, linkDraft, onClose }) {
    const form = detail.data
    const location = useLocation()
    const navigate = useNavigate()
    const futureActionsId = useId()
    const { registerNavigationGuard } = useItemModal()
    const { signal, isWorking, saving, deleting, save, remove } = useFormManagement(form.id)
    const currentLinks = useFormLinks(form.id)
    const [review, setReview] = useState(null)
    const allowClose = useRef(false)
    const savedForm = useRef(form)
    const savedLinks = useRef(null)
    const { register, control, handleSubmit, resetField, setValue, getValues, formState: { isDirty, errors } } = useForm({
        defaultValues: formDefaults(form),
        resolver: zodResolver(FormMetadataSchema),
    })
    const links = useWatch({ control, name: "links" }) ?? []
    const tags = useTagLookup(useWatch({ control, name: "tags" }) ?? [])
    const reviewing = !!review && (review === "links" ? currentLinks.isFetching : detail.isFetching)
    const working = saving || deleting || reviewing

    useLayoutEffect(() => {
        if (!currentLinks.data || savedLinks.current !== null || signal.aborted) return
        savedLinks.current = currentLinks.data
        resetField("links", { defaultValue: currentLinks.data })
        if (linkDraft) {
            // The form already exists. Keep pending additions without removing any confirmed links.
            const intended = rebaseFormLinks(currentLinks.data, [], linkDraft)
            if (!sameFormLinks(intended, currentLinks.data)) setValue("links", intended, { shouldDirty: true })
        }
    }, [currentLinks.data, linkDraft, resetField, setValue, signal])

    const hasDraft = isDirty || (!!linkDraft?.length && !currentLinks.data)
    useLayoutEffect(() => registerNavigationGuard(() =>
        !isWorking() && (allowClose.current || !hasDraft || window.confirm("Discard unsaved changes to this form?"))
    ), [registerNavigationGuard, isWorking, hasDraft])

    function reconcileMetadata(latest, draft, keepDraft) {
        const edits = keepDraft ? metadataPatch(draft, savedForm.current) : {}
        const remaining = keepDraft ? metadataPatch(draft, latest) : {}
        const fields = formDefaults(latest)
        savedForm.current = latest
        for (const [field, key] of Object.entries(metadataFields)) {
            resetField(field, { defaultValue: fields[field] })
            if (Object.hasOwn(edits, key) && Object.hasOwn(remaining, key)) {
                setValue(field, draft[field], { shouldDirty: true })
            }
        }
    }

    function reconcileLinks(latest, draft) {
        const intended = rebaseFormLinks(latest, savedLinks.current ?? [], draft)
        savedLinks.current = latest
        resetField("links", { defaultValue: latest })
        if (!sameFormLinks(intended, latest)) setValue("links", intended, { shouldDirty: true })
    }

    function close(message) {
        toast.add({ title: message, type: "success" })
        allowClose.current = true
        onClose()
    }

    function openFormPage(page) {
        if (onClose()) {
            navigate(`/forms/${encodeURIComponent(form.id)}/${page}`, {
                state: {
                    librarySearch: location.pathname === "/library" ? location.search : "",
                    ...(page === "test" && { title: form.title, timeToFinish: form.time_to_finish }),
                },
            })
        }
    }

    async function onSubmit(fields) {
        if (signal.aborted || review || isWorking()) return
        const draft = getValues()
        const patch = metadataPatch(fields, savedForm.current)
        const metadata = Object.keys(patch).length ? patch : undefined
        const pendingLinks = savedLinks.current && !sameFormLinks(draft.links, savedLinks.current) ? draft.links : undefined
        if (!metadata && !pendingLinks) return

        try {
            const result = await save({ metadata, links: pendingLinks })
            if (!result || signal.aborted) return
            if (result.saved) {
                close("Form updated")
                return
            }

            const metadataMatches = result.stage === "metadata" && result.form &&
                Object.keys(metadataPatch(draft, result.form)).length === 0
            if (result.form) reconcileMetadata(result.form, draft, result.stage === "metadata")
            if (result.links) reconcileLinks(result.links, draft.links)
            if (metadataMatches && !pendingLinks) {
                close("Form updated")
                return
            }
            const reread = result.stage === "metadata" ? result.form : result.links
            setReview(reread ? null : result.stage)
            toast.add({
                title: metadataMatches ? "Form details saved. Link changes are pending."
                    : result.stage === "metadata" ? "Could not confirm the form update"
                    : result.form ? "Form details saved, but some links may not have been saved" : "Could not confirm all link changes",
                description: reread ? "Review the remaining changes before saving again." : "Reload the current values before saving again.",
                type: "error",
            })
        } catch {
            if (!signal.aborted) toast.add({ title: "Could not confirm the form update", type: "error" })
        }
    }

    async function onDelete() {
        if (signal.aborted || review || isWorking() ||
            !window.confirm(`Delete “${form.title}” and its associated links, attempts, and results?`)) return
        try {
            const result = await remove()
            if (!result || signal.aborted) return
            if (result.deleted || result.missing) {
                close(result.deleted ? "Form deleted" : "Form is no longer available")
                return
            }
            const draft = getValues()
            if (result.form) reconcileMetadata(result.form, draft, true)
            if (result.links) reconcileLinks(result.links, draft.links)
            if (!result.form) setReview("delete")
            else if (!result.links && savedLinks.current) setReview("links")
            toast.add({ title: "Could not confirm form deletion", type: "error" })
        } catch {
            if (!signal.aborted) toast.add({ title: "Could not confirm form deletion", type: "error" })
        }
    }

    async function reviewChanges() {
        const query = review === "links" ? currentLinks : detail
        const result = await query.refetch({ cancelRefetch: false })
        if (signal.aborted) return
        if (result.isError) {
            if (review === "delete" && result.error instanceof Response && result.error.status === 404) {
                close("Form is no longer available")
            } else {
                toast.add({ title: `Could not reload ${review === "links" ? "links" : "the form"}`, type: "error" })
            }
            return
        }
        const draft = getValues()
        if (review === "links") reconcileLinks(result.data, draft.links)
        else reconcileMetadata(result.data, draft, true)
        setReview(null)
    }

    return (
        <form noValidate onSubmit={event => handleSubmit(onSubmit)(event)} className="flex min-h-0 flex-1 flex-col" aria-busy={working}>
            <ItemModalLayout
                header={<ItemModalHeader title={form.title} tags={tags} links={links} badgesClassName="max-h-[min(6rem,18dvh)] overflow-y-auto" />}
                footer={<ItemModalFooter
                    submitLabel={saving ? "Saving…" : "Save changes"}
                    submitDisabled={working || !!review || !isDirty}
                    onDelete={onDelete}
                    deleteDisabled={working || !!review}
                    onCancel={onClose}
                    cancelDisabled={working}
                />}
            >
                <FieldGroup>
                    {review && (
                        <div className="space-y-2">
                            <p role="alert" className="text-sm">Reload the current values before trying again.</p>
                            <Button type="button" size="sm" variant="outline" disabled={working} onClick={reviewChanges}>
                                {review === "links" ? "Reload links" : "Reload form"}
                            </Button>
                        </div>
                    )}
                    <FormMetadataFields register={register} errors={errors} disabled={working} />
                    <ItemRelationsFields
                        control={control}
                        sourceType="form"
                        sourceId={form.id}
                        disabled={working}
                        linksDisabled={!currentLinks.data || review === "links"}
                        linksStatus={!currentLinks.data && (currentLinks.isError ? (
                            <div className="flex flex-wrap items-center gap-2">
                                <span role="alert">Could not load links.</span>
                                <Button type="button" variant="outline" size="sm" disabled={working || currentLinks.isFetching}
                                    onClick={() => currentLinks.refetch({ cancelRefetch: false })}>Retry links</Button>
                            </div>
                        ) : "Loading links…")}
                    />
                    <div className="space-y-2">
                        <div className="flex flex-wrap gap-2">
                            <Button type="button" size="sm" variant="outline" disabled={working || !!review} onClick={() => openFormPage("questions")}>
                                Build questions
                            </Button>
                            <Button type="button" size="sm" variant="outline" disabled={working || !!review || !form.questions?.length}
                                onClick={() => openFormPage("test")}>Take test</Button>
                            <Button type="button" size="sm" variant="outline" disabled aria-describedby={futureActionsId}>
                                View results
                            </Button>
                        </div>
                        {!form.questions?.length && <p className="text-sm text-muted-foreground">Add questions before taking this test.</p>}
                        <p id={futureActionsId} className="text-sm text-muted-foreground">Result history is coming in a later update.</p>
                    </div>
                </FieldGroup>
            </ItemModalLayout>
        </form>
    )
}

export function FormUpdateModal({ id, linkDraft, onClose }) {
    const detail = useFormDetail(id)
    return (
        <ItemDetailsState label="form" loading={!detail.data} error={!detail.data && detail.isError} onRetry={() => detail.refetch()}>
            {detail.data && <FormEditor detail={detail} linkDraft={linkDraft} onClose={onClose} />}
        </ItemDetailsState>
    )
}
