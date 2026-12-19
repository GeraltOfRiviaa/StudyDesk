import { useTranslation } from "react-i18next"
import { useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { CreateNoteSchema } from "@/schemas";
import { api } from "@/api/client";
import { readApiError } from "@/api/errors";
import { toast } from "@/lib/toast";

import { NoteFields } from "@/components/notes/NoteFields";
import { ItemModalLayout } from "@/components/items/shared/ItemModalLayout";
import { ItemModalHeader } from "@/components/items/shared/ItemModalHeader";
import { ItemModalFooter } from "@/components/items/shared/ItemModalFooter";
import { Button } from "@/components/ui/button";
import { ItemRelationsFields } from "@/components/items/shared/ItemRelationsFields";
import { FieldGroup } from "@/components/ui/field";
import { syncItemLinks } from "@/api/linkApi";
import { useModalWork } from "@/hooks/useModalWork";
import { reportTourAction } from "@/onboarding/tourActions";

// CREATE NOTE MODAL
export function NoteCreateModal({ onClose, initialTagIds = [] }) {
    const { t } = useTranslation()
    const { signal, write } = useModalWork();
    const [imagePending, setImagePending] = useState(false);
    const form = useForm({
        resolver: zodResolver(CreateNoteSchema),
        defaultValues: {
            title: "",
            content: "",
            tags: initialTagIds,
            links: [],
        },
    });
    async function onSubmit(data) {
        if (imagePending) return;
        let created = false;
        const links = form.getValues("links") ?? [];
        try {
            await write(async sessionSignal => {
                const note = await api("/notes/", {
                    method: "POST",
                    json: { title: data.title, content: data.content, tags: data.tags },
                    signal: sessionSignal,
                });
                created = true;
                // The note write may outlive this modal. Link writes need its live scope.
                signal.throwIfAborted();
                await syncItemLinks("note", note.inserted_id, links, { signal, writeSignal: sessionSignal });
                reportTourAction("note-created", { id: note.inserted_id, title: data.title, tags: data.tags });
            });
            if (signal.aborted) return;
            toast.add({ title: t("library:noteCreated"), type: "success" });
        } catch (error) {
            if (signal.aborted) return;
            const payload = await readApiError(error);
            if (signal.aborted) return;
            if (payload?.code === "note_image_sync_interrupted") {
                toast.add({ title: t("library:noteImageSyncPending"), description: t("library:retryNoteLinks"), type: "error" });
                onClose?.();
                return;
            }
            console.error("Could not fully save note", error);
            toast.add({
                title: created ? t("library:noteCreateLinkFailed") : t("library:noteCreateUnconfirmed"),
                description: created ? t("library:retryNoteLinks") : t("library:checkLibrary"),
                type: "error",
            });
            if (!created) return;
        }

        // Do not retry note creation if a later link request fails.
        form.reset();
        onClose?.()
    }

    return (
        <form data-tour="note-create" onSubmit={form.handleSubmit(onSubmit)} className="flex min-h-0 flex-1 flex-col">
            <ItemModalLayout
                header={<ItemModalHeader title={t("library:createNote")} />}
                footer={
                    <ItemModalFooter
                        submitLabel={t("shared:create")}
                        submitDisabled={form.formState.isSubmitting || imagePending}
                        actions={<Button type="button" size="sm" variant="outline" onClick={onClose}>{t("shared:cancel")}</Button>}
                    />
                }
            >
                <FieldGroup>
                    <NoteFields control={form.control} prefix="create-note" onImagePending={setImagePending} />
                    <ItemRelationsFields control={form.control} />
                </FieldGroup>
            </ItemModalLayout>
        </form>
    );
}
