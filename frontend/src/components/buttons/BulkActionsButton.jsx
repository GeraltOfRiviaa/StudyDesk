import { useTranslation } from "react-i18next"
import { useRef, useState } from "react"
import { ChevronDown } from "lucide-react"
import { Button } from "@/components/ui/button"
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from "@/components/ui/dialog"
import {
    DropdownMenu,
    DropdownMenuGroup,
    DropdownMenuTrigger,
    DropdownMenuContent,
    DropdownMenuItem,
} from "@/components/ui/dropdown-menu"
import { BulkSetTagsModal } from "@/components/library/BulkSetTagsModal"
import { useBulkDelete } from "@/hooks/useBulkDelete"
import { useBulkRemoveLinks } from "@/hooks/useBulkRemoveLinks"
import { useBulkSetTags } from "@/hooks/useBulkSetTags"
import { useBulkUnlinkTags } from "@/hooks/useBulkUnlinkTags"
import { bulkErrorDescription, bulkTargetKey } from "@/api/bulkApi"
import { useUser } from "@/context/AuthContext"

export function BulkActionsButton({ size, selected, itemsMode, onDeleteSettled, compact = false, disabled = false }) {
    const { t } = useTranslation()
    const { session } = useUser()
    const [action, setAction] = useState(null)
    const submitting = useRef(false)
    const bulkDelete = useBulkDelete(onDeleteSettled)
    const setTags = useBulkSetTags()
    const unlinkTags = useBulkUnlinkTags()
    const removeLinks = useBulkRemoveLinks()
    const isPending = bulkDelete.isPending || setTags.isPending || unlinkTags.isPending || removeLinks.isPending

    const itemActionsDisabled = !itemsMode || !selected.length || isPending

    const confirmations = {
        unlinkTags: {
            title: t("library:unlinkTags"),
            description: count => t("library:confirmUnlinkTags", { count }),
            submit: unlinkTags.mutateAsync,
        },
        removeLinks: {
            title: t("library:removeLinks"),
            description: count => t("library:confirmRemoveLinks", { count }),
            submit: removeLinks.mutateAsync,
        },
        delete: {
            title: t("shared:delete"),
            description: count => t(itemsMode ? "library:confirmDeleteItems" : "library:confirmDeleteTags", { count }),
            submit: bulkDelete.mutateAsync,
        },
    }

    const confirmation = confirmations[action?.kind]
    const itemCount = action?.items.length ?? 0

    const openAction = kind => setAction({ kind, items: selected })
    const closeAction = () => {
        if (!submitting.current) setAction(null)
    }

    async function submitAction(submit, tags) {
        if (!itemCount || submitting.current || session.signal.aborted) return

        submitting.current = true
        try {
            await submit({ items: action.items, tags })
            if (!session.signal.aborted) setAction(null)
        } catch (error) {
            if (session.signal.aborted) return
            // A failed batch can report completed targets anywhere in the selection.
            const completed = new Set((error.completedItems ?? []).map(bulkTargetKey))
            const remaining = action.items.filter(item => !completed.has(bulkTargetKey(item)))
            const [field, label] = {
                setTags: ["modified", "modifications"],
                unlinkTags: ["modified", "modifications"],
                removeLinks: ["deleted", "link removals"],
                delete: ["deleted", "deletions"],
            }[action.kind]
            const errorMessage = bulkErrorDescription(error, action.items.length, field, label)
            setAction(remaining.length ? { ...action, items: remaining, errorMessage } : null)
        } finally {
            submitting.current = false
        }
    }

    return (
        <>
            <DropdownMenu>
                <DropdownMenuTrigger
                    disabled={disabled || !selected.length || isPending}
                    render={
                        <Button variant="outline" size={size} className="px-2" aria-label={t("library:bulkActions")}>
                            <ChevronDown data-icon="inline-start" />
                            {compact ? <span className="hidden @min-[360px]/tile:inline">{t("library:bulkActions")}</span> : t("library:bulkActions")}
                        </Button>
                    }
                />
                <DropdownMenuContent>
                    <DropdownMenuGroup>
                        <DropdownMenuItem disabled={itemActionsDisabled} onClick={() => openAction("setTags")}>
                            {t("library:setTags")}
                        </DropdownMenuItem>
                        <DropdownMenuItem disabled={itemActionsDisabled} onClick={() => openAction("unlinkTags")}>
                            {t("library:unlinkTags")}
                        </DropdownMenuItem>
                        <DropdownMenuItem disabled={itemActionsDisabled} onClick={() => openAction("removeLinks")}>
                            {t("library:removeLinks")}
                        </DropdownMenuItem>
                        <DropdownMenuItem variant="destructive" onClick={() => openAction("delete")}>
                            {t("shared:delete")}
                        </DropdownMenuItem>
                    </DropdownMenuGroup>
                </DropdownMenuContent>
            </DropdownMenu>

            {action?.kind === "setTags" && (
                <BulkSetTagsModal
                    itemCount={itemCount}
                    errorMessage={action.errorMessage}
                    isPending={isPending}
                    onApply={tags => submitAction(setTags.mutateAsync, tags)}
                    onClose={closeAction}
                />
            )}

            {/* This generates the warning*/}
            {confirmation && (
                <Dialog open onOpenChange={open => { if (!open) closeAction() }}>
                    <DialogContent showCloseButton={!isPending}>
                        <DialogHeader>
                            <DialogTitle>{confirmation.title}</DialogTitle>
                            <DialogDescription>{confirmation.description(itemCount)}</DialogDescription>
                        </DialogHeader>
                        {action.errorMessage && <p role="alert" className="text-destructive">{action.errorMessage}</p>}
                        <DialogFooter>
                            <Button type="button" variant="outline" disabled={isPending} onClick={closeAction}>
                                {t("shared:cancel")}
                            </Button>
                            <Button
                                type="button"
                                variant="destructive"
                                disabled={isPending}
                                onClick={() => submitAction(confirmation.submit)}
                            >
                                {isPending ? t("library:working") : confirmation.title}
                            </Button>
                        </DialogFooter>
                    </DialogContent>
                </Dialog>
            )}
        </>
    )
}
