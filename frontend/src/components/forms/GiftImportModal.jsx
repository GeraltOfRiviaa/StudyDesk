import { useId, useLayoutEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { useItemModal } from "@/context/ItemsModalContext"
import { useGiftImport } from "@/hooks/useGiftImport"
import { formDefaults, formMetadata, FormMetadataSchema } from "@/lib/formMetadata"
import { parseGift, readGiftFile } from "@/lib/gift"
import { QUESTION_TYPES } from "@/lib/questionBuilder"
import { toast } from "@/lib/toast"
import { GiftIssues } from "./GiftIssues"

const MAX_FILE_BYTES = 4 * 1024 * 1024

export function GiftImportModal({ onClose }) {
    const { t } = useTranslation()
    const { registerNavigationGuard, openItem } = useItemModal()
    const { save, pending, signal, isWorking } = useGiftImport()
    const [preview, setPreview] = useState(null)
    const [name, setName] = useState("")
    const [confirmed, setConfirmed] = useState(false)
    const [reading, setReading] = useState(false)
    const [fileError, setFileError] = useState(null)
    const [outcome, setOutcome] = useState(null)
    const readingToken = useRef(0)
    const fieldId = useId()
    const targetId = outcome?.id
    const locked = Boolean(targetId) || outcome?.kind === "createUnconfirmed"
    const stopped = ["createUnconfirmed", "stale", "missing", "confirm"].includes(outcome?.kind)
    const nameResult = FormMetadataSchema.safeParse(formDefaults({ title: name }))
    const needsConfirmation = Boolean(preview?.skipped.length)

    useLayoutEffect(() => registerNavigationGuard(() => !isWorking()), [isWorking, registerNavigationGuard])

    async function selectFile(file) {
        const token = ++readingToken.current
        setReading(false)
        setPreview(null)
        setName("")
        setConfirmed(false)
        setFileError(null)
        setOutcome(null)
        if (!file) return
        if (!/\.(gift|txt)$/i.test(file.name)) {
            setFileError("extension")
            return
        }
        if (file.size > MAX_FILE_BYTES) {
            setFileError("fileSize")
            return
        }
        setReading(true)
        try {
            const source = await readGiftFile(file)
            if (signal.aborted || token !== readingToken.current) return
            setName(file.name.replace(/\.(gift|txt)$/i, ""))
            setPreview(parseGift(source))
        } catch {
            if (!signal.aborted && token === readingToken.current) setFileError("fileRead")
        } finally {
            if (!signal.aborted && token === readingToken.current) setReading(false)
        }
    }

    const canSave = !pending && !stopped && nameResult.success && preview?.questions.length &&
        (!needsConfirmation || confirmed)

    async function submit(event) {
        event.preventDefault()
        if (!canSave) return
        const result = await save({ metadata: formMetadata(nameResult.data), questions: preview.questions })
        if (!result || signal.aborted) return
        if (result.kind === "saved" || result.kind === "cleanup") {
            toast.add({ title: t("forms:gift.imported"), type: "success" })
            onClose()
        } else {
            setOutcome(result)
        }
    }

    return (
        <form className="flex min-h-0 flex-col gap-4" noValidate onSubmit={submit} aria-busy={reading || pending}>
            <DialogHeader className="pr-8">
                <DialogTitle>{t("forms:gift.import")}</DialogTitle>
                <DialogDescription>{t("forms:gift.importDescription")}</DialogDescription>
            </DialogHeader>
            <div className="min-h-0 space-y-4 overflow-y-auto p-1">
                <div className="space-y-2">
                    <Label htmlFor={`${fieldId}-file`}>{t("forms:gift.file")}</Label>
                    <Input id={`${fieldId}-file`} type="file" accept=".gift,.txt" disabled={locked || pending}
                        onChange={event => void selectFile(event.target.files[0])} />
                    {fileError && <p role="alert" className="text-destructive">{t(`forms:gift.${fileError}`)}</p>}
                    {reading && <p role="status">{t("forms:gift.reading")}</p>}
                </div>
                {preview && <>
                    <div className="space-y-2">
                        <Label htmlFor={`${fieldId}-name`}>{t("forms:gift.quizName")}</Label>
                        <Input id={`${fieldId}-name`} value={name} onChange={event => setName(event.target.value)}
                            disabled={locked || pending} aria-invalid={!nameResult.success}
                            aria-describedby={nameResult.success ? undefined : `${fieldId}-name-error`} />
                        {!nameResult.success && <p id={`${fieldId}-name-error`} className="text-destructive">
                            {t(nameResult.error.issues[0].message)}
                        </p>}
                    </div>
                    <GiftIssues {...preview} />
                    {!preview.questions.length ? <p role="alert">{t("forms:gift.noQuestions")}</p> : <>
                        <h3 className="font-medium">{t("forms:gift.preview", { count: preview.questions.length })}</h3>
                        <ol className="list-decimal space-y-3 pl-6">
                            {preview.questions.map(question => <li key={question.id} className="wrap-anywhere">
                                <p className="whitespace-pre-wrap font-medium">{question.title}</p>
                                <p className="text-muted-foreground">{t(QUESTION_TYPES[question.input_type])}</p>
                                <ul className="list-disc pl-5">
                                    {question.options.map(option => <li key={option.id} className="whitespace-pre-wrap">
                                        {option.answer}{question.correct_options.includes(option.id) && (
                                            <span className="ml-2 font-semibold">{t("forms:gift.correct")}</span>
                                        )}
                                    </li>)}
                                </ul>
                            </li>)}
                        </ol>
                    </>}
                </>}
                {outcome && <p role="alert" className="text-destructive">
                    {t(`forms:gift.${outcome.kind === "createFailed" || outcome.kind === "createUnconfirmed"
                        ? outcome.kind : stopped ? "saveStopped" : "savePending"}`)}
                    {outcome.message && ` ${outcome.message}`}
                </p>}
            </div>
            {needsConfirmation && preview.questions.length > 0 && <div className="flex items-start gap-2">
                <Checkbox id={`${fieldId}-subset`} checked={confirmed} disabled={pending || locked}
                    onCheckedChange={setConfirmed} />
                <Label className="leading-normal" htmlFor={`${fieldId}-subset`}>{t("forms:gift.confirmSubset")}</Label>
            </div>}
            <DialogFooter>
                <Button type="button" variant="outline" disabled={pending} onClick={onClose}>{t("shared:close")}</Button>
                {targetId && outcome.kind !== "missing" && <Button type="button" variant="outline" disabled={pending}
                    onClick={() => openItem("form", targetId)}>{t("forms:gift.openCreated")}</Button>}
                <Button type="submit" disabled={!canSave}>
                    {pending ? t("forms:creating") : targetId ? t("forms:gift.retrySave") : t("forms:gift.createQuiz")}
                </Button>
            </DialogFooter>
        </form>
    )
}
