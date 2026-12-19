import { lazy, Suspense, useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { api } from "@/api/client";
import { useUser } from "@/context/AuthContext";
import { useItemModal } from "@/context/ItemsModalContext";
import { useItemEditorDetail } from "@/hooks/useItemPreview";
import { itemPreviewKey } from "@/lib/accountQueries";
import { useTranslation } from "react-i18next"
import { ITEM_TYPES, isItemModalAvailable } from "@/lib/itemTypes";
import { NoteCreateModal } from "@/components/notes/NoteCreateModal";
import { FileCreateModal } from "@/components/files/FileCreateModal";
import { FileUpdateModal } from "@/components/files/FileUpdateModal";
import { FormCreateModal } from "@/components/forms/FormCreateModal";
import { FormUpdateModal } from "@/components/forms/FormUpdateModal";
import { GiftImportModal } from "@/components/forms/GiftImportModal";
import { UpdateNote } from "@/components/notes/NoteUpdateModal";
import { TagCreateModal } from "@/components/tags/TagsCreateModal";
import { UpdateTag } from "@/components/tags/TagsUpdateModal";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { ItemDetailsState } from "@/components/items/shared/ItemDetailsState";

const EventCreateModal = lazy(() => import("@/components/events/EventCreateModal").then(module => ({ default: module.EventCreateModal })));
const EventUpdateModal = lazy(() => import("@/components/events/EventUpdateModal").then(module => ({ default: module.EventUpdateModal })));

function TagDetails({ id, signal: modalSignal, children }) {
    const [item, setItem] = useState(null);
    const [error, setError] = useState(false);

    useEffect(() => {
        const controller = new AbortController();
        const signal = AbortSignal.any([controller.signal, modalSignal]);

        api(`/tags/${id}`, { signal })
            .then(data => {
                if (!signal.aborted) setItem(data);
            })
            .catch(error => {
                if (signal.aborted) return;
                console.error("Could not fetch tag", error);
                setError(true);
            });

        return () => controller.abort();
    }, [id, modalSignal]);

    const onUpdated = updated => {
        if (!modalSignal.aborted) setItem(updated);
    };

    return (
        <ItemDetailsState label="tag" loading={!item} error={error}>
            {item && !error ? children(item, onUpdated) : null}
        </ItemDetailsState>
    );
}

function NoteOrFileDetails({ type, id, signal, children }) {
    const { session } = useUser();
    const queryClient = useQueryClient();
    const detail = useItemEditorDetail(type, id);
    const onUpdated = updated => {
        if (!signal.aborted) queryClient.setQueryData(itemPreviewKey(session.userId, type, id), updated);
    };

    // A background refresh must not unmount an editor with unsaved changes.
    return (
        <ItemDetailsState label={type} loading={!detail.data} error={!detail.data && detail.isError}
            onRetry={type === "file" ? () => detail.refetch() : undefined}>
            {detail.data ? children(detail.data, onUpdated) : null}
        </ItemDetailsState>
    );
}

function ItemModalContent({ activeItem, onClose }) {
    const { t } = useTranslation()
    const { type, id, action, signal } = activeItem;
    const noteType = ITEM_TYPES.note;

    if (type === noteType.type && action === "create") {
        return <NoteCreateModal onClose={onClose} initialTagIds={activeItem.initialTagIds} />;
    }

    if (type === ITEM_TYPES.file.type && action === "create") {
        return <FileCreateModal onClose={onClose} initialTagIds={activeItem.initialTagIds} />;
    }

    if (type === ITEM_TYPES.form.type && action === "create") {
        return <FormCreateModal onClose={onClose} initialTagIds={activeItem.initialTagIds} />;
    }

    if (type === ITEM_TYPES.form.type && action === "update") {
        return <FormUpdateModal id={id} onClose={onClose} linkDraft={activeItem.linkDraft} />;
    }

    if (type === ITEM_TYPES.form.type && action === "importGift") {
        return <GiftImportModal onClose={onClose} />;
    }

    if (type === ITEM_TYPES.event.type) {
        return (
            <Suspense fallback={<ItemDetailsState label="event editor" loading />}>
                {action === "create" ? <EventCreateModal onClose={onClose}
                    initialDate={activeItem.initialDate} initialTagIds={activeItem.initialTagIds} /> :
                    <EventUpdateModal id={id} onClose={onClose} linkDraft={activeItem.linkDraft} />}
            </Suspense>
        );
    }

    if (type === "tag" && action === "create") {
        return <TagCreateModal onClose={onClose} />;
    }

    if (type === noteType.type && action === "update") {
        return (
            <NoteOrFileDetails type="note" id={id} signal={signal}>
                {(note, onUpdated) => (
                    <UpdateNote note={note} onClose={onClose} onUpdated={onUpdated} />
                )}
            </NoteOrFileDetails>
        );
    }

    if (type === ITEM_TYPES.file.type && action === "update") {
        return (
            <NoteOrFileDetails type="file" id={id} signal={signal}>
                {(file, onUpdated) => (
                    <FileUpdateModal file={file} onClose={onClose} onUpdated={onUpdated} />
                )}
            </NoteOrFileDetails>
        );
    }

    if (type === "tag" && action === "update") {
        return (
            <TagDetails id={id} signal={signal}>
                {(tag, onUpdated) => (
                    <UpdateTag tag={tag} onClose={onClose} onUpdated={onUpdated} />
                )}
            </TagDetails>
        );
    }

    const message = t(action === "create" ? "shared:createUnavailable" : "shared:editUnavailable");

    return (
        <>
            <DialogTitle className="sr-only">{message}</DialogTitle>
            <p>{message}</p>
        </>
    );
}

export function ItemModalRenderer() {
    const { activeItem, closeItem } = useItemModal();

    if (!activeItem || activeItem.signal.aborted || !isItemModalAvailable(activeItem.type, activeItem.action)) return null;
    const close = () => closeItem(activeItem);

    return (
        <Dialog open onOpenChange={open => { if (!open) close(); }}>
            <DialogContent className="flex max-h-[90dvh] flex-col overflow-hidden">
                <ItemModalContent
                    key={activeItem.opening}
                    activeItem={activeItem}
                    onClose={close}
                />
            </DialogContent>
        </Dialog>
    );
}
