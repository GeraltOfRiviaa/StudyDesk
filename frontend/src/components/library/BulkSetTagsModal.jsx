import { useTranslation } from "react-i18next"
import { useState } from "react"
import { MAX_BULK_TAGS } from "@/api/bulkApi"
import { TagSelector } from "@/components/tags/TagSelector"
import { Button } from "@/components/ui/button"
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from "@/components/ui/dialog"

export function BulkSetTagsModal({ itemCount, errorMessage, isPending, onApply, onClose }) {
    const { t } = useTranslation()
    const [tags, setTags] = useState([])
    const overLimit = tags.length > MAX_BULK_TAGS

    return (
        <Dialog open onOpenChange={open => { if (!open) onClose() }}>
            <DialogContent className="max-h-[90dvh] overflow-y-auto" showCloseButton={!isPending}>
                <DialogHeader>
                    <DialogTitle>{t("library:setTags")}</DialogTitle>
                    <DialogDescription>
                        {t("library:addTagsTo", { count: itemCount })}
                    </DialogDescription>
                </DialogHeader>

                {errorMessage && <p role="alert" className="text-destructive">{errorMessage}</p>}
                <TagSelector value={tags} onChange={setTags} allowCreate={false} disabled={isPending} />
                {overLimit && (
                    <p role="alert">{t("library:selectTagsLimit", { limit: MAX_BULK_TAGS })}</p>
                )}

                <DialogFooter>
                    <Button type="button" variant="outline" onClick={onClose} disabled={isPending}>
                        {t("shared:cancel")}
                    </Button>
                    <Button
                        type="button"
                        onClick={() => onApply(tags)}
                        disabled={isPending || !tags.length || overLimit}
                    >
                        {isPending ? t("library:applying") : t("library:applyTags")}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    )
}
