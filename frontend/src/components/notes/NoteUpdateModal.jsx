import { useTranslation } from "react-i18next"
import { reportTourAction } from "@/onboarding/tourActions"
import { useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { UpdateNoteSchema } from "@/schemas";
import { api } from "@/api/client";
import { readApiError } from "@/api/errors";
import { toast } from "@/lib/toast";
import { NoteFields } from "@/components/notes/NoteFields";
import { ItemModalLayout } from "@/components/items/shared/ItemModalLayout";
import { ItemModalHeader } from "@/components/items/shared/ItemModalHeader";
import { ItemModalFooter } from "@/components/items/shared/ItemModalFooter";
import { ItemRelationsFields } from "@/components/items/shared/ItemRelationsFields";
import { ItemViewModeSwitch } from "@/components/items/shared/ItemViewModeSwitch";
import { FieldGroup } from "@/components/ui/field";
import { lazy, Suspense, useState, useEffect, useRef } from "react";
import { useItemModal } from "@/context/ItemsModalContext";
import { useItemViewMode } from "@/hooks/useItemViewMode";
import { useModalWork } from "@/hooks/useModalWork";
import { getItemLinks, syncItemLinks } from "@/api/linkApi";
import { deleteWithToast } from "@/utils/deleteWithToast";
import { useTagLookup } from "@/hooks/useTagLookup";

const MarkdownViewer = lazy(() => import("@/components/notes/MarkdownViewer"));

// UPDATE NOTE FORM
export function UpdateNote({
    note,
    onUpdated,
    onClose
}) {
    const { t } = useTranslation()
    const [linksLoading, setLinksLoading] = useState(true);
    const [linksError, setLinksError] = useState(null);
    const [linkAttempt, setLinkAttempt] = useState(0);
    const [deleting, setDeleting] = useState(false);
    const [imagePending, setImagePending] = useState(false);
    const linksMayHaveChanged = useRef(false);
    const allowNavigation = useRef(false);
    const { registerNavigationGuard } = useItemModal();
    const { signal, write } = useModalWork();

    const form = useForm({
        resolver: zodResolver(UpdateNoteSchema),
        defaultValues: {
            title: note.title ?? "",
            content: note.content ?? "",
            tags: note.tags ?? [],
            links: note.links ?? [],
        },
    });

    const selectedTags = useWatch({ control: form.control, name: "tags" }) ?? [];
    const selectedLinks = useWatch({ control: form.control, name: "links" }) ?? [];
    const noteTags = useTagLookup(selectedTags);

    const { register, reset, resetField } = form;
    const { isDirty, isSubmitting, defaultValues } = form.formState;
    const working = isSubmitting || deleting;
    const { viewMode, onViewModeChange, canDiscardDraft } = useItemViewMode({
        itemType: "note", isDirty, resetDraft, isBlocked: () => working,
    });

    // Ask before leaving an editor that has unsaved changes.
    useEffect(() => registerNavigationGuard(() =>
        allowNavigation.current || canDiscardDraft()
    ), [registerNavigationGuard, canDiscardDraft]);

    // The notes endpoint does not include links; fetch them separately.
    useEffect(() => {
        const controller = new AbortController();
        const readSignal = AbortSignal.any([controller.signal, signal]);

        getItemLinks("note", note.id, { signal: readSignal })
            .then(links => {
                if (readSignal.aborted) return;
                // Register the field for the header even while its editor is unmounted.
                register("links");
                resetField("links", { defaultValue: links });
                setLinksLoading(false);
            })
            .catch(error => {
                if (readSignal.aborted) return;
                console.error("Could not load note links", error);
                setLinksError("library:reopenNote");
                setLinksLoading(false);
            });

        return () => controller.abort();
    }, [note.id, linkAttempt, register, resetField, signal]);

    function resetDraft() {
        // The metadata write may have succeeded before a link write failed.
        reset({ title: note.title ?? "", content: note.content ?? "", tags: note.tags ?? [], links: defaultValues.links });
        if (linksMayHaveChanged.current) {
            linksMayHaveChanged.current = false;
            setLinksLoading(true);
            setLinkAttempt(previous => previous + 1);
        }
    }

    async function onSubmit(data) {
        if (viewMode || deleting || imagePending || linksLoading || linksError) return;

        let updatedNote;
        const links = form.getValues("links") ?? [];
        try {
            await write(async sessionSignal => {
                updatedNote = await api(`/notes/${note.id}`, {
                    method: "PATCH",
                    json: { title: data.title, content: data.content, tags: data.tags },
                    signal: sessionSignal,
                });
                signal.throwIfAborted();
                await syncItemLinks("note", note.id, links, { signal, writeSignal: sessionSignal });
            });
        } catch (error) {
            if (signal.aborted) return;
            const payload = await readApiError(error);
            if (signal.aborted) return;
            if (payload?.code === "note_image_sync_interrupted") {
                linksMayHaveChanged.current = true;
                // Refresh the saved baseline without throwing away the manual link draft.
                const saved = await api(`/notes/${note.id}`, { signal }).catch(() => null);
                if (signal.aborted) return;
                if (saved) onUpdated?.(saved);
                toast.add({ title: t("library:noteImageSyncPending"), description: t("library:retrySaveLinks"), type: "error" });
                return;
            }
            console.error("Could not fully update note", error);
            if (updatedNote) {
                linksMayHaveChanged.current = true;
                onUpdated?.(updatedNote);
            }
            toast.add({
                title: updatedNote ? t("library:noteSavedLinkFailed") : t("library:noteUpdateUnconfirmed"),
                description: updatedNote ? t("library:retrySaveLinks") : t("library:checkLibrary"),
                type: "error",
            });
            return;
        }

        if (signal.aborted) return;
        toast.add({ title: t("library:noteUpdated"), type: "success" });
        allowNavigation.current = true;
        onUpdated?.(updatedNote);
        reportTourAction("note-saved", updatedNote);
        onClose?.();
    }

    const handleDelete = async () => {
        if (viewMode || working) return;
        setDeleting(true);
        try {
            await write(sessionSignal => deleteWithToast("note", note.id, { signal: sessionSignal, modalSignal: signal }),
                { containers: true });
            if (!signal.aborted) onClose?.();
        } catch {
            // The active modal already received feedback from deleteWithToast.
        } finally {
            if (!signal.aborted) setDeleting(false);
        }
    }

    const linkStatus = linksLoading ? <p role="status">{t("library:loadingLinks")}</p>
        : linksError && <p role="alert">{t(linksError)}</p>;

    return (
        <form data-tour="note-update" onSubmit={event => form.handleSubmit(onSubmit)(event)} className="flex min-h-0 flex-1 flex-col">
            <ItemModalLayout
                header={
                    <ItemModalHeader title={note.title} tags={noteTags} links={linkStatus ? undefined : selectedLinks} titleClassName="text-2xl">
                        <ItemViewModeSwitch name="note-view-mode" viewMode={viewMode} onViewModeChange={onViewModeChange}
                            disabled={working} />
                    </ItemModalHeader>
                }
                footer={
                    <ItemModalFooter
                        viewMode={viewMode}
                        className="flex-row justify-center sm:justify-center"
                        submitLabel={t("library:saveChanges")}
                        submitDisabled={working || imagePending || linksLoading || !!linksError}
                        onDelete={handleDelete}
                        deleteDisabled={working}
                    />
                }
            >
                {viewMode ? (
                    <>
                        <Suspense fallback={<p role="status">{t("shared:loading")}</p>}>
                            <MarkdownViewer content={note.content} />
                        </Suspense>
                        {linkStatus}
                    </>
                ) : (
                    linkStatus || <FieldGroup>
                        <NoteFields control={form.control} prefix="edit-note" onImagePending={setImagePending} />
                        <ItemRelationsFields control={form.control} sourceType="note" sourceId={note.id} />
                    </FieldGroup>
                )}
            </ItemModalLayout>
        </form>
    );
}

