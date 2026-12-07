import { lazy, Suspense, useEffect, useState } from "react";
import { api } from "@/api/client";
import { getFile } from "@/api/filesApi";
import { useItemModal } from "@/context/ItemsModalContext";
import { ITEM_TYPES, isItemModalAvailable } from "@/lib/itemTypes";
import { NoteCreateModal } from "@/components/notes/NoteCreateModal";
import { FileCreateModal } from "@/components/files/FileCreateModal";
import { FileUpdateModal } from "@/components/files/FileUpdateModal";
import { FormCreateModal } from "@/components/forms/FormCreateModal";
import { FormUpdateModal } from "@/components/forms/FormUpdateModal";
import { UpdateNote } from "@/components/notes/NoteUpdateModal";
import { TagCreateModal } from "@/components/tags/TagsCreateModal";
import { UpdateTag } from "@/components/tags/TagsUpdateModal";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { ItemDetailsState } from "@/components/items/shared/ItemDetailsState";

const EventCreateModal = lazy(() => import("@/components/events/EventCreateModal").then(module => ({ default: module.EventCreateModal })));
const EventUpdateModal = lazy(() => import("@/components/events/EventUpdateModal").then(module => ({ default: module.EventUpdateModal })));

function ItemDetails({ id, collection, label, signal: modalSignal, loadItem, children }) {
    const [item, setItem] = useState(null);
    const [error, setError] = useState(false);
    const [attempt, setAttempt] = useState(0);

    useEffect(() => {
        const controller = new AbortController();
        const signal = AbortSignal.any([controller.signal, modalSignal]);

        (loadItem ? loadItem(id, { signal }) : api(`/${collection}/${id}`, { signal }))
            .then(data => {
                if (!signal.aborted) setItem(data);
            })
            .catch(error => {
                if (signal.aborted) return;
                console.error(`Could not fetch ${label}`, error);
                setError(true);
            });

        return () => controller.abort();
    }, [attempt, collection, id, label, loadItem, modalSignal]);

    function retry() {
        setError(false);
        setAttempt(previous => previous + 1);
    }
    const onUpdated = updated => {
        if (!modalSignal.aborted) setItem(updated);
    };

    return (
        <ItemDetailsState label={label} loading={!item} error={error} onRetry={loadItem ? retry : undefined}>
            {item && !error ? children(item, onUpdated) : null}
        </ItemDetailsState>
    );
}

function ItemModalContent({ activeItem, onClose }) {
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

    if (type === ITEM_TYPES.event.type) {
        return (
            <Suspense fallback={<ItemDetailsState label="event editor" loading />}>
                {action === "create" ? <EventCreateModal onClose={onClose} /> :
                    <EventUpdateModal id={id} onClose={onClose} linkDraft={activeItem.linkDraft} />}
            </Suspense>
        );
    }

    if (type === "tag" && action === "create") {
        return <TagCreateModal onClose={onClose} />;
    }

    if (type === noteType.type && action === "update") {
        return (
            <ItemDetails id={id} collection={noteType.collection} label="note" signal={signal}>
                {(note, onUpdated) => (
                    <UpdateNote note={note} onClose={onClose} onUpdated={onUpdated} />
                )}
            </ItemDetails>
        );
    }

    if (type === ITEM_TYPES.file.type && action === "update") {
        return (
            <ItemDetails id={id} label="file" signal={signal} loadItem={getFile}>
                {(file, onUpdated) => (
                    <FileUpdateModal file={file} onClose={onClose} onUpdated={onUpdated} />
                )}
            </ItemDetails>
        );
    }

    if (type === "tag" && action === "update") {
        return (
            <ItemDetails id={id} collection="tags" label="tag" signal={signal}>
                {(tag, onUpdated) => (
                    <UpdateTag tag={tag} onClose={onClose} onUpdated={onUpdated} />
                )}
            </ItemDetails>
        );
    }

    const label = ITEM_TYPES[type]?.label ?? "Item";
    const operation = action === "create" ? "creation" : "editing";

    return (
        <>
            <DialogTitle className="sr-only">{label} unavailable</DialogTitle>
            <p>{label} {operation} is unavailable.</p>
        </>
    );
}

export function ItemModalRenderer() {
    const { activeItem, closeItem } = useItemModal();

    if (!activeItem || activeItem.signal.aborted || !isItemModalAvailable(activeItem.type, activeItem.action)) return null;
    const close = () => closeItem(activeItem);

    return (
        <Dialog open onOpenChange={open => { if (!open) close(); }}>
            <DialogContent className="flex max-h-[90dvh] flex-col overflow-hidden sm:max-w-xl md:max-w-2xl">
                <ItemModalContent
                    key={activeItem.opening}
                    activeItem={activeItem}
                    onClose={close}
                />
            </DialogContent>
        </Dialog>
    );
}
