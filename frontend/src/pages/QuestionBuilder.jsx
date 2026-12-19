import { useTranslation } from "react-i18next"
import { useCallback, useLayoutEffect, useState } from "react"
import { useBeforeUnload, useBlocker, useLocation, useNavigate, useOutletContext, useParams } from "react-router-dom"
import { Plus } from "lucide-react"
import { BackButton } from "@/components/buttons/BackButton"
import { QuestionEditor } from "@/components/forms/QuestionEditor"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { useUser } from "@/context/AuthContext"
import { useFormDetail } from "@/hooks/useFormManagement"
import { readQuestionForm, useQuestionSave } from "@/hooks/useQuestionSave"
import { withBackLocation } from "@/lib/backNavigation"
import { createQuestionIds, MAX_QUESTIONS, moveFormEntry, questionPayload, reorderTarget, sameQuestions, validateQuestions } from "@/lib/questionBuilder"
import { toast } from "@/lib/toast"
import { reportTourAction } from "@/onboarding/tourActions"

function BuilderConfirmation({ title, description, cancel, action, confirm }) {
    const { t } = useTranslation()
    return (
        <Dialog open onOpenChange={open => { if (!open) cancel() }}>
            <DialogContent showCloseButton={false}>
                <DialogHeader>
                    <DialogTitle>{title}</DialogTitle>
                    <DialogDescription>{description}</DialogDescription>
                </DialogHeader>
                <DialogFooter>
                    <Button type="button" variant="outline" onClick={cancel}>{t("shared:cancel")}</Button>
                    <Button type="button" variant="destructive" onClick={confirm}>{action}</Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    )
}

function useDraftNavigation(shouldWarn, working, signal) {
    const { t } = useTranslation()
    const registerLogoutGuard = useOutletContext()
    // AuthProvider aborts the old session before redirecting. A private draft must never block that redirect.
    const blocker = useBlocker(({ currentLocation, nextLocation }) =>
        !signal.aborted && (shouldWarn || working) && currentLocation.pathname !== nextLocation.pathname)
    useBeforeUnload(event => {
        if (signal.aborted || (!shouldWarn && !working)) return
        event.preventDefault()
        event.returnValue = true
    })
    useLayoutEffect(() => registerLogoutGuard(() =>
        !working && (!shouldWarn || window.confirm(t("forms:discardQuestionsLogout")))
    ), [registerLogoutGuard, shouldWarn, working, t])
    return blocker
}

function BuilderEditor({ initialForm, session, signal }) {
    const { t } = useTranslation()
    const location = useLocation()
    const navigate = useNavigate()
    const [base, setBase] = useState(initialForm)
    const [questions, setQuestions] = useState(() => questionPayload(initialForm.questions))
    const [ids] = useState(() => {
        const allocator = createQuestionIds()
        allocator.reserve(initialForm.questions)
        return allocator
    })
    const [error, setError] = useState(null)
    const [notice, setNotice] = useState(null)
    const [review, setReview] = useState(null)
    const [reloadConfirm, setReloadConfirm] = useState(false)
    const { working, save, check, reload } = useQuestionSave(base.id, session, signal)
    const dirty = !sameQuestions(questions, base.questions)
    const canTakeTest = base.questions.length > 0 && !dirty && !working && !review
    const shouldWarn = dirty || review?.kind === "unknown"
    const blocker = useDraftNavigation(shouldWarn, working, signal)
    const frozen = working || review?.kind === "confirm" || review?.kind === "unknown" || review?.kind === "cleanup"

    useLayoutEffect(() => {
        if (!error?.questionId) return
        const card = document.getElementById(`builder-question-${error.questionId}`)
        if (!card) return
        // Focus after rendering the error so assistive technology can read the field and its message.
        const target = card.querySelector("input[aria-invalid], select[aria-invalid], textarea[aria-invalid], fieldset[aria-invalid] input") ?? card
        target.focus({ preventScroll: true })
        card.scrollIntoView({ block: "start" })
    }, [error])

    function replaceDraft(form) {
        const next = questionPayload(form.questions)
        ids.reserve(next)
        setBase(form)
        setQuestions(next)
        setError(null)
    }

    const edit = useCallback(update => {
        setQuestions(update)
        setError(null)
    }, [])

    const updateQuestion = useCallback(question => {
        edit(current => current.map(item => item.id === question.id ? question : item))
    }, [edit])

    const addOption = useCallback(id => {
        const option = ids.option(id)
        edit(current => current.map(item => item.id === id ? { ...item, options: [...item.options, option] } : item))
    }, [edit, ids])

    const moveOption = useCallback((questionId, optionId, index) => {
        edit(current => current.map(item => item.id === questionId
            ? { ...item, options: moveFormEntry(item.options, optionId, index) } : item))
    }, [edit])

    const moveQuestion = useCallback((id, index) => {
        edit(current => moveFormEntry(current, id, index))
    }, [edit])

    const removeQuestion = useCallback(id => {
        edit(current => current.filter(question => question.id !== id))
    }, [edit])

    function addQuestion() {
        const id = ids.question()
        const question = {
            id, title: "", input_type: "single_choice", options: [ids.option(id), ids.option(id)], correct_options: [],
        }
        edit(current => [...current, question])
    }

    function showOutcome(result, request) {
        if (!result) return
        setNotice(null)
        switch (result.kind) {
            case "saved":
            case "loaded":
                setReview(null)
                replaceDraft(result.form)
                if (result.kind === "saved") reportTourAction("questions-saved", result.form)
                toast.add({ title: result.kind === "loaded" ? t("forms:questionsReloaded") : t("forms:questionsSaved"), type: "success" })
                break
            case "confirm":
                setReview({ ...result, request })
                break
            case "cleanup":
                replaceDraft(result.form)
                setReview({ kind: "cleanup" })
                setNotice(t("forms:cleanupAdvice"))
                break
            case "retry":
                setReview(null)
                setNotice(t("forms:unchangedAdvice"))
                break
            case "stale":
                setReview({ kind: "stale" })
                setNotice(t("forms:staleAdvice"))
                break
            case "missing":
                setReview({ kind: "missing" })
                setNotice(t("forms:missingWithDraft"))
                break
            case "unknown":
                setReview({ kind: "unknown", request })
                setNotice(t("forms:saveUnverified"))
                break
            default:
                // A definite failure on the no-op cleanup request still leaves cleanup unverified.
                if (review?.kind !== "cleanup") setReview(null)
                setNotice(result.message || t("forms:saveFailedDraft"))
                toast.add({ title: t("forms:saveFailed"), type: "error" })
        }
    }

    async function submit(request) {
        showOutcome(await save(request, base), request)
    }

    function startSave() {
        const validation = validateQuestions(questions)
        if (validation) {
            setError(validation)
            return
        }
        void submit({ questions: questionPayload(questions), expected_questions_version: base.questions_version, confirm: false })
    }

    async function reloadDraft() {
        setReloadConfirm(false)
        const result = await reload()
        if (result?.form) showOutcome(result)
        else if (result) setNotice(t("forms:reloadFailedDraft"))
    }

    function openTest() {
        navigate(`/forms/${encodeURIComponent(base.id)}/test`, {
            state: withBackLocation(location, { title: base.title, timeToFinish: base.time_to_finish }),
        })
    }

    return (
        <section data-tour="question-builder" className="flex h-full flex-col overflow-y-auto [scrollbar-color:var(--border)_transparent]" aria-busy={working}>
            <header className="mx-auto w-full max-w-6xl sticky top-0 z-10 flex flex-wrap items-center justify-between gap-3 bg-background p-2 sm:p-4">
                <div className="min-w-0">
                    <BackButton />
                </div>
                <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
                    <Button type="button" variant="outline" data-tour="questions-test" disabled={!canTakeTest} onClick={openTest}>{t("forms:takeTest")}</Button>
                    <Button type="button" onClick={startSave} disabled={!dirty || working || !!review}>
                        {working ? t("forms:working") : t("forms:saveQuestions")}
                    </Button>
                </div>
            </header>
            <div className="mx-auto w-full max-w-3xl space-y-6 p-2 sm:p-4">
                <div className="space-y-1">
                    <h1 className="text-xl font-semibold">{t("forms:buildQuestions")}</h1>
                    <p className="break-words text-base font-medium">{base.title}</p>
                    {base.description && <p className="whitespace-pre-wrap break-words text-sm text-muted-foreground">{base.description}</p>}
                </div>
                {notice && <div className="space-y-2 rounded-md border bg-card p-3 text-sm">
                    <p role="status">{notice}</p>
                    {review?.kind === "stale" && <Button type="button" variant="outline" disabled={working}
                        onClick={() => setReloadConfirm(true)}>{t("forms:loadLatest")}</Button>}
                    {review?.kind === "unknown" && <Button type="button" variant="outline" disabled={working}
                        onClick={async () => showOutcome(await check(review.request, base), review.request)}>{t("forms:checkSaved")}</Button>}
                    {review?.kind === "cleanup" && <Button type="button" variant="outline" disabled={working} onClick={startSave}>
                        {t("forms:finishCleanup")}
                    </Button>}
                </div>}
                {error && !error.questionId && <p role="alert" className="text-sm text-destructive">{error.message}</p>}
                <ol className="space-y-6" aria-label={t("forms:questions")}>
                    {questions.map((question, index) => (
                        <li key={question.id} id={`builder-question-${question.id}`} tabIndex={-1} className="scroll-mt-20"
                            {...reorderTarget("question", index, moveQuestion, frozen)}>
                            <QuestionEditor question={question} position={index + 1} total={questions.length}
                                update={updateQuestion} disabled={frozen} error={error?.questionId === question.id ? error : null}
                                addOption={addOption} moveOption={moveOption} moveQuestion={moveQuestion} removeQuestion={removeQuestion} />
                        </li>
                    ))}
                </ol>
                <div className="flex justify-center">
                    <Button type="button" size="icon" variant="outline" aria-label={t("forms:addQuestion")} onClick={addQuestion}
                        disabled={frozen || questions.length >= MAX_QUESTIONS}><Plus /></Button>
                </div>
            </div>
            {blocker.state === "blocked" && !working && <BuilderConfirmation
                title={shouldWarn ? t("forms:discardDraftQuestions") : t("forms:leaveBuilderConfirm")}
                description={shouldWarn ? t("forms:draftLost") : t("forms:requestFinished")}
                action={shouldWarn ? t("forms:discardAndLeave") : t("forms:leaveBuilder")}
                cancel={blocker.reset} confirm={blocker.proceed} />}
            {blocker.state === "blocked" && working && <Dialog open onOpenChange={open => { if (!open) blocker.reset() }}>
                <DialogContent>
                    <DialogHeader>
                        <DialogTitle>{t("forms:questionsChecking")}</DialogTitle>
                        <DialogDescription>{t("forms:stayDuringRequest")}</DialogDescription>
                    </DialogHeader>
                    <DialogFooter><Button type="button" onClick={blocker.reset}>{t("forms:stayHere")}</Button></DialogFooter>
                </DialogContent>
            </Dialog>}
            {blocker.state !== "blocked" && review?.kind === "confirm" && !working && <BuilderConfirmation
                title={t("forms:replaceQuestionsConfirm")}
                description={t("forms:replaceResultsCount", { count: review.count })}
                action={t("forms:saveAndDelete")} cancel={() => setReview(null)}
                confirm={() => submit({ ...review.request, confirm: true })} />}
            {blocker.state !== "blocked" && reloadConfirm && <BuilderConfirmation title={t("forms:loadLatestConfirm")}
                description={t("forms:reloadReplacesDraft")} action={t("forms:discardAndReload")}
                cancel={() => setReloadConfirm(false)} confirm={reloadDraft} />}
        </section>
    )
}

function BuilderPage({ id, session }) {
    const { t } = useTranslation()
    const [controller] = useState(() => new AbortController())
    const [signal] = useState(() => AbortSignal.any([controller.signal, session.signal]))
    useLayoutEffect(() => () => controller.abort(), [controller])
    const detail = useFormDetail(id, { signal, load: readQuestionForm })
    const [initialForm, setInitialForm] = useState(null)
    // Start from a fresh read and let the editor own its draft across later cache updates.
    if (!initialForm && detail.isSuccess && detail.isFetchedAfterMount) setInitialForm(detail.data)
    if (initialForm) return <BuilderEditor initialForm={initialForm} session={session} signal={signal} />
    const missing = detail.error instanceof Response && [400, 404, 422].includes(detail.error.status)
    return (
        <section className="space-y-4 p-4">
            <BackButton />
            <h1 className="text-xl font-semibold">{t("forms:buildQuestions")}</h1>
            {missing ? <p role="alert">{t("forms:formUnavailable")}</p> : detail.isError ? (
                <div className="space-y-2">
                    <p role="alert">{t("forms:loadFormFailed")}</p>
                    <Button type="button" variant="outline" onClick={() => detail.refetch()}>{t("shared:retry")}</Button>
                </div>
            ) : <p role="status">{t("forms:loadingQuestions")}</p>}
        </section>
    )
}

export function QuestionBuilder() {
    const { formId } = useParams()
    const { session } = useUser()
    const id = formId.toLowerCase()
    return <BuilderPage key={`${session.version}:${id}`} id={id} session={session} />
}
