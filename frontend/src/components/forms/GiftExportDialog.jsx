import { useState } from "react"
import { useTranslation } from "react-i18next"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { downloadBlob } from "@/lib/downloadBlob"
import { exportGift, giftFilename } from "@/lib/gift"
import { toast } from "@/lib/toast"
import { GiftIssues } from "./GiftIssues"

export function GiftExportDialog({ form, onClose }) {
    const { t } = useTranslation()
    const [result] = useState(() => exportGift(form.questions))
    const [filename] = useState(() => giftFilename(form.title))

    function download() {
        try {
            downloadBlob(new Blob([result.text], { type: "text/plain;charset=utf-8" }), filename)
            onClose()
        } catch {
            toast.add({ title: t("forms:gift.downloadFailed"), type: "error" })
        }
    }

    return (
        <Dialog open onOpenChange={open => { if (!open) onClose() }}>
            <DialogContent showCloseButton={false} className="flex max-h-[90dvh] flex-col overflow-hidden">
                <DialogHeader>
                    <DialogTitle>{t("forms:gift.export")}</DialogTitle>
                    <DialogDescription>{t("forms:gift.exportDescription")}</DialogDescription>
                </DialogHeader>
                <div className="min-h-0 space-y-3 overflow-y-auto p-1">
                    <p className="wrap-anywhere font-medium">{filename}</p>
                    <p>{t("forms:gift.exportMetadata")}</p>
                    <GiftIssues {...result} />
                    {!result.text && <p role="alert">{t("forms:gift.noExportQuestions")}</p>}
                </div>
                <DialogFooter>
                    <Button type="button" variant="outline" onClick={onClose}>{t("shared:cancel")}</Button>
                    <Button type="button" disabled={!result.text} onClick={download}>{t("forms:gift.download")}</Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    )
}
