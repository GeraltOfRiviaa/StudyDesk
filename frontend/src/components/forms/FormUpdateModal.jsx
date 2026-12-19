import { useTranslation } from "react-i18next"
import { useLayoutEffect, useRef, useState } from "react"
import { useLocation, useNavigate } from "react-router-dom"
import { useForm, useWatch } from "react-hook-form"
import { zodResolver } from "@hookform/resolvers/zod"
import { FormHistoryStatus } from "@/components/forms/FormHistoryStatus"
import { FormMetadataFields } from "@/components/forms/FormMetadataFields"
import { FormView } from "@/components/forms/FormView"
import { GiftExportDialog } from "@/components/forms/GiftExportDialog"
import { ItemDetailsState } from "@/components/items/shared/ItemDetailsState"
import { ItemModalFooter } from "@/components/items/shared/ItemModalFooter"
import { ItemModalHeader } from "@/components/items/shared/ItemModalHeader"
import { ItemModalLayout } from "@/components/items/shared/ItemModalLayout"
import { ItemRelationsFields } from "@/components/items/shared/ItemRelationsFields"
import { ItemViewModeSwitch } from "@/components/items/shared/ItemViewModeSwitch"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { FieldGroup } from "@/components/ui/field"
import { useUser } from "@/context/AuthContext"
import { useItemModal } from "@/context/ItemsModalContext"
import { useFormDetail, useFormLinks, useFormManagement } from "@/hooks/useFormManagement"
import { useFormResultHistory, useFormResultsReset } from "@/hooks/useFormResults"
import { useItemViewMode } from "@/hooks/useItemViewMode"
import { useTagLookup } from "@/hooks/useTagLookup"
import { formDefaults, FormMetadataSchema, metadataPatch, rebaseFormLinks, sameFormLinks } from "@/lib/formMetadata"
import { toast } from "@/lib/toast"
import { withBackLocation } from "@/lib/backNavigation"

const metadataFields = {
    title: "title", description: "description", minutes: "time_to_finish", seconds: "time_to_finish", tags: "tags",
}
const resetMessages = {
    reset: "forms:resetDone",
    conflict: "forms:resetConflict",
    rejected: "forms:resetFailed",
    uncertain: "forms:resetUnconfirmed",
}

function FormEditor({ detail, linkDraft, onClose }) {
    const { t } = useTranslation()
    const form = detail.data
    const location = useLocation()
    const navigate = useNavigate()
    const { session } = useUser()
    const { registerNavigationGuard } = useItemModal()
    const { signal, isWorking, saving, deleting, save, remove } = useFormManagement(form.id)
    const currentLinks = useFormLinks(form.id)
    const { reset: resetResults, working: resetting, isResetting } = useFormResultsReset(form.id, session)
    const history = useFormResultHistory(form.id, session, resetting)
    const [review, setReview] = useState(null)
    const [discardedLinkDraft, setDiscardedLinkDraft] = useState(false)
    const [confirmRevision, setConfirmRevision] = useState(null)
    const [recoveryRevision, setRecoveryRevision] = useState(null)
    const [resetNotice, setResetNotice] = useState(null)
    const [exportOpen, setExportOpen] = useState(false)
    const allowClose = useRef(false)
    const savedForm = useRef(form)
    const savedLinks = useRef(null)
    const { register, control, handleSubmit, reset, resetField, setValue, getValues,
        formState: { isDirty, isSubmitting, errors, defaultValues } } = useForm({
        defaultValues: formDefaults(form),
        resolver: zodResolver(FormMetadataSchema),
    })
    const links = useWatch({ control, name: "links" }) ?? []
    const tagIds = useWatch({ control, name: "tags" }) ?? []
    const reviewing = !!review && (review === "links" ? currentLinks.isFetching : detail.isFetching)
    const working = saving || deleting || reviewing || resetting
    const blocked = working || !!review
    const hasDraft = isDirty || (!!linkDraft?.length && !discardedLinkDraft && !currentLinks.data)
    const { viewMode, onViewModeChange, canDiscardDraft } = useItemViewMode({
        itemType: "form", isDirty: hasDraft, resetDraft,
        isBlocked: () => !!review || isSubmitting || isWorking() || isResetting(),
    })
    const tags = useTagLookup(viewMode ? (form.tags ?? []) : tagIds)
    const canReset = history.items.length > 0 && !history.badCursor &&
        Number.isSafeInteger(history.revision) && recoveryRevision === null

    useLayoutEffect(() => {
        if (!currentLinks.data || savedLinks.current !== null || signal.aborted) return
        savedLinks.current = currentLinks.data
        // The link selector is unmounted in View, but resetField needs the field registered.
        register("links")
        resetField("links", { defaultValue: currentLinks.data })
        if (linkDraft?.length && !discardedLinkDraft) {
            // The form already exists. Keep pending additions without removing any confirmed links.
            const intended = rebaseFormLinks(currentLinks.data, [], linkDraft)
            if (!sameFormLinks(intended, currentLinks.data)) setValue("links", intended, { shouldDirty: true })
        }
    }, [currentLinks.data, discardedLinkDraft, linkDraft, register, resetField, setValue, signal])

    useLayoutEffect(() => registerNavigationGuard(() =>
        !isWorking() && !isResetting() && (allowClose.current || canDiscardDraft())
    ), [registerNavigationGuard, isWorking, isResetting, canDiscardDraft])

    function resetDraft() {
        savedForm.current = form
        reset({ ...formDefaults(form), links: savedLinks.current ?? [] })
        // A late link response can still populate saved badges, but must not restore discarded additions.
        setDiscardedLinkDraft(true)
    }

    async function confirmResultsReset(revision) {
        if (viewMode || review || signal.aborted || isSubmitting || isWorking() || isResetting()) return
        setConfirmRevision(null)
        setResetNotice(null)
        const outcome = await resetResults(revision)
        if (!outcome || signal.aborted) return
        // If cleanup is uncertain, only a retry with the same revision can confirm this reset.
        setRecoveryRevision(outcome === "uncertain" ? revision : null)
        setResetNotice(resetMessages[outcome])
    }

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
                state: withBackLocation(location, {
                    title: form.title,
                    ...(page === "test" && { timeToFinish: form.time_to_finish }),
                }),
            })
        }
    }

    async function onSubmit(fields) {
        if (viewMode || signal.aborted || review || isWorking() || isResetting()) return
        const draft = getValues()
        const patch = metadataPatch(fields, savedForm.current)
        const metadata = Object.keys(patch).length ? patch : undefined
        const pendingLinks = savedLinks.current && !sameFormLinks(draft.links, savedLinks.current) ? draft.links : undefined
        if (!metadata && !pendingLinks) return

        try {
            const result = await save({ metadata, links: pendingLinks })
            if (!result || signal.aborted) return
            if (result.saved) {
                close(t("forms:updated"))
                return
            }

            const metadataMatches = result.stage === "metadata" && result.form &&
                Object.keys(metadataPatch(draft, result.form)).length === 0
            if (result.form) reconcileMetadata(result.form, draft, result.stage === "metadata")
            if (result.links) reconcileLinks(result.links, draft.links)
            if (metadataMatches && !pendingLinks) {
                close(t("forms:updated"))
                return
            }
            const reread = result.stage === "metadata" ? result.form : result.links
            setReview(reread ? null : result.stage)
            toast.add({
                title: metadataMatches ? t("forms:detailsSavedLinksPending")
                    : result.stage === "metadata" ? t("forms:updateUnconfirmed")
                    : result.form ? t("forms:someLinksPending") : t("forms:linksUnconfirmed"),
                description: reread ? t("forms:reviewChanges") : t("forms:reloadBeforeSave"),
                type: "error",
            })
        } catch {
            if (!signal.aborted) toast.add({ title: t("forms:updateUnconfirmed"), type: "error" })
        }
    }

    async function onDelete() {
        if (viewMode || signal.aborted || review || isWorking() || isResetting() ||
            !window.confirm(t("forms:confirmDelete", { title: form.title }))) return
        try {
            const result = await remove()
            if (!result || signal.aborted) return
            if (result.deleted || result.missing) {
                close(result.deleted ? t("forms:deleted") : t("forms:noLongerAvailable"))
                return
            }
            const draft = getValues()
            if (result.form) reconcileMetadata(result.form, draft, true)
            if (result.links) reconcileLinks(result.links, draft.links)
            if (!result.form) setReview("delete")
            else if (!result.links && savedLinks.current) setReview("links")
            toast.add({ title: t("forms:deleteUnconfirmed"), type: "error" })
        } catch {
            if (!signal.aborted) toast.add({ title: t("forms:deleteUnconfirmed"), type: "error" })
        }
    }

    async function reviewChanges() {
        const query = review === "links" ? currentLinks : detail
        const result = await query.refetch({ cancelRefetch: false })
        if (signal.aborted) return
        if (result.isError) {
            if (review === "delete" && result.error instanceof Response && result.error.status === 404) {
                close(t("forms:noLongerAvailable"))
            } else {
                toast.add({ title: t(review === "links" ? "forms:reloadLinksFailed" : "forms:reloadFormFailed"), type: "error" })
            }
            return
        }
        const draft = getValues()
        if (review === "links") reconcileLinks(result.data, draft.links)
        else reconcileMetadata(result.data, draft, true)
        setReview(null)
    }

    const linksStatus = !currentLinks.data && (currentLinks.isError ? (
        <div className="flex flex-wrap items-center gap-2">
            <span role="alert">{t("forms:loadLinksFailed")}</span>
            <Button type="button" size="sm" variant="outline" disabled={working || currentLinks.isFetching}
                onClick={() => currentLinks.refetch({ cancelRefetch: false })}>{t("forms:retryLinks")}</Button>
        </div>
    ) : <p role="status">{t("forms:loadingLinks")}</p>)
    const questionsHint = !form.questions?.length && <p className="text-sm text-muted-foreground">{t("forms:addQuestionsToTake")}</p>

    return (
        <form noValidate onSubmit={event => handleSubmit(onSubmit)(event)} className="flex min-h-0 flex-1 flex-col" aria-busy={working}>
            <ItemModalLayout
                header={<ItemModalHeader title={form.title} tags={tags} links={viewMode ? defaultValues.links : links}
                    titleClassName="mb-1 text-xl font-semibold sm:text-2xl" badgesClassName="max-h-[min(6rem,18dvh)] overflow-y-auto">
                    <ItemViewModeSwitch name="form-view-mode" viewMode={viewMode} onViewModeChange={onViewModeChange}
                        disabled={blocked || isSubmitting} />
                </ItemModalHeader>}
                footer={<ItemModalFooter
                    viewMode={viewMode}
                    submitLabel={saving ? t("forms:saving") : t("library:saveChanges")}
                    submitDisabled={blocked || !isDirty}
                    onDelete={onDelete}
                    deleteDisabled={blocked}
                    className="flex-row flex-wrap justify-center sm:justify-center"
                    actions={<>
                        <Button type="button" size="sm" variant="outline" disabled={blocked} onClick={() => openFormPage("questions")}>
                            {t("forms:editQuestions")}
                        </Button>
                        <Button type="button" size="sm" variant="outline" disabled={blocked} onClick={() => openFormPage("results")}>
                            {t("forms:viewResults")}
                        </Button>
                        <Button type="button" size="sm" variant="outline" disabled={blocked || !form.questions?.length}
                            onClick={() => openFormPage("test")}>{t("forms:takeTest")}</Button>
                        <Button type="button" size="sm" variant="outline" disabled={blocked || isSubmitting}
                            onClick={() => setExportOpen(true)}>{t("forms:gift.export")}</Button>
                        {!viewMode && canReset && <Button type="button" size="sm" variant="destructive" disabled={blocked || isSubmitting}
                            onClick={() => setConfirmRevision(history.revision)}>{t("forms:resetResults")}</Button>}
                    </>}
                />}
            >
                {viewMode ? <div className="mx-auto max-w-xl space-y-3 px-1 pb-1">
                    <FormView form={form} history={history} />
                    <FormHistoryStatus history={history} />
                    {hasDraft && <p className="text-sm text-muted-foreground">{t("forms:editPendingLinks")}</p>}
                    {linksStatus}
                    {questionsHint}
                </div> : <FieldGroup className="mx-auto max-w-xl px-1 pb-1">
                    {review && (
                        <div className="space-y-2">
                            <p role="alert" className="text-sm">{t("forms:reloadBeforeRetry")}</p>
                            <Button type="button" size="sm" variant="outline" disabled={working} onClick={reviewChanges}>
                                {review === "links" ? t("forms:reloadLinks") : t("forms:reloadForm")}
                            </Button>
                        </div>
                    )}
                    {resetting && <p role="status" className="text-sm">{t("forms:resettingResults")}</p>}
                    {resetNotice && <p role="status" className="text-sm">{t(resetNotice)}</p>}
                    {recoveryRevision !== null && <Button type="button" variant="outline" disabled={blocked || isSubmitting}
                        className="self-start" onClick={() => confirmResultsReset(recoveryRevision)}>{t("forms:retryReset")}</Button>}
                    <FormHistoryStatus history={history} disabled={working} showLoading={false} />
                    <FormMetadataFields register={register} errors={errors} disabled={working} />
                    <ItemRelationsFields
                        control={control}
                        sourceType="form"
                        sourceId={form.id}
                        disabled={working}
                        linksDisabled={!currentLinks.data || review === "links"}
                        linksStatus={linksStatus}
                    />
                    {questionsHint}
                </FieldGroup>}
            </ItemModalLayout>
            {exportOpen && <GiftExportDialog form={form} onClose={() => setExportOpen(false)} />}
            {confirmRevision !== null && <Dialog open onOpenChange={open => { if (!open) setConfirmRevision(null) }}>
                <DialogContent showCloseButton={false}>
                    <DialogHeader>
                        <DialogTitle>{t("forms:confirmReset")}</DialogTitle>
                        <DialogDescription>{t("forms:confirmResetBody")}</DialogDescription>
                    </DialogHeader>
                    <DialogFooter>
                        <Button type="button" variant="outline" onClick={() => setConfirmRevision(null)}>{t("shared:cancel")}</Button>
                        <Button type="button" variant="destructive" onClick={() => confirmResultsReset(confirmRevision)}>{t("forms:resetResults")}</Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>}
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
