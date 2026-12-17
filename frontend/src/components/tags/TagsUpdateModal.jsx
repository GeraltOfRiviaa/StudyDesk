import { useTranslation } from "react-i18next"
import { DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { UpdateTagSchema } from "@/schemas";
import { apiErrorMessage } from "@/api/errors"
import { api } from "@/api/client";
import { toast } from "@/lib/toast";
import { TagFields } from "@/components/tags/TagsFields"
import { ItemModalLayout } from "@/components/items/shared/ItemModalLayout"
import { useState } from "react";
import { deleteWithToast } from "@/utils/deleteWithToast";
import { useModalWork } from "@/hooks/useModalWork";


// UPDATE TAG FORM
// Rendered inside TagRow's DialogContent. `tag` is the detail response (with usage).
export function UpdateTag({ tag, onUpdated, onClose }) {
    const { t } = useTranslation()
    const { signal, write } = useModalWork();
    const [confirmingDelete, setConfirmingDelete] = useState(false);
    const [isDeleting, setIsDeleting] = useState(false);
    const [deleteError, setDeleteError] = useState(null);
    const form = useForm({
        resolver: zodResolver(UpdateTagSchema),
        defaultValues: { name: tag.name ?? "", color: tag.color ?? "#3b82f6" },
    });

    async function onSubmit(data) {
        try {
            const updatedTag = await write(sessionSignal => api(`/tags/${tag.id}`, {
                method: "PATCH",
                json: { name: data.name, color: data.color },
                signal: sessionSignal,
            }));
            if (signal.aborted) return;

            toast.add({ title: t("library:tagUpdated"), type: "success" });
            onUpdated?.({ ...tag, ...updatedTag });
            onClose?.();
        } catch {
            if (signal.aborted) return;
            toast.add({
                title: t("library:tagUpdateFailed"),
                description: t("library:tryLater"),
                type: "error",
            });
        }
    }

    const handleDelete = async () => {
        if (isDeleting) return;
        setIsDeleting(true);
        setDeleteError(null);
        try {
            await write(sessionSignal => deleteWithToast("tag", tag.id, { signal: sessionSignal, modalSignal: signal }),
                { containers: true });
            if (!signal.aborted) onClose?.();
        } catch (error) {
            if (signal.aborted) return;
            if (error.status === 404) {
                onClose?.();
            } else if (error.status === 503) {
                const message = await apiErrorMessage(error);
                if (signal.aborted) return;
                setDeleteError(message);
                // Cleanup may have changed usage even when the tag still exists.
                try {
                    const updated = await api(`/tags/${tag.id}`, { signal });
                    if (!signal.aborted) onUpdated?.(updated);
                } catch (refreshError) {
                    if (!signal.aborted && refreshError.status === 404) onClose?.();
                }
            } else {
                setDeleteError(t("library:tagDeleteFailed"));
            }
        } finally {
            if (!signal.aborted) setIsDeleting(false);
        }
    }

    const { total, by_collection } = tag.usage;

    return (
        <form onSubmit={event => {
            if (confirmingDelete) event.preventDefault()
            else void form.handleSubmit(onSubmit)(event)
        }} className="flex min-h-0 flex-1 flex-col">
            <ItemModalLayout
                header={<DialogHeader className="shrink-0 pb-3"><DialogTitle className="text-2xl">{t("library:editTag")}</DialogTitle></DialogHeader>}
                footer={<DialogFooter className="shrink-0 sm:justify-start">
                    {confirmingDelete ? <>
                        <Button type="button" size="sm" variant="destructive" disabled={isDeleting} onClick={handleDelete}>
                            {t("library:confirmDelete")}
                        </Button>
                        <Button type="button" size="sm" variant="outline" disabled={isDeleting} onClick={() => {
                            setConfirmingDelete(false);
                            setDeleteError(null);
                        }}>{t("shared:back")}</Button>
                    </> : <>
                        <Button type="submit" size="sm" disabled={form.formState.isSubmitting}>{t("library:saveChanges")}</Button>
                        <Button type="button" size="sm" variant="destructive" onClick={() => setConfirmingDelete(true)}>{t("shared:delete")}</Button>
                        <Button type="button" size="sm" variant="outline" onClick={onClose}>{t("shared:cancel")}</Button>
                    </>}
                </DialogFooter>}>
                <div className="flex flex-col gap-4">
                    <TagFields form={form} prefix="edit-tag" />
                    <div className="text-sm text-muted-foreground">
                        {total === 0
                            ? t("library:unusedTag")
                            : t("library:tagUsage", { count: total }) + " " +
                            Object.entries(by_collection).filter(([, n]) => n > 0).map(([coll, n]) => `${t(`shared:${coll}`)} (${n})`).join(", ")}
                    </div>
                    {confirmingDelete && <div className="flex flex-col gap-2">
                        <p className="text-sm">
                            {total > 0 ? t("library:tagUsageConfirm", { count: total }) : t("library:deleteTag")}
                        </p>
                        {deleteError && <p role="alert" className="text-destructive">{deleteError}</p>}
                    </div>}
                </div>
            </ItemModalLayout>
        </form>
    );
}
