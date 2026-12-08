import { useCallback, useLayoutEffect, useState } from "react"
import { useBeforeUnload, useBlocker, useLocation, useNavigate, useOutletContext, useParams } from "react-router-dom"
import { Plus } from "lucide-react"
import { BackButton } from "@/components/ui/BackButton"
import { QuestionEditor } from "@/components/forms/QuestionEditor"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { useUser } from "@/context/AuthContext"
import { useFormDetail } from "@/hooks/useFormManagement"
import { readQuestionForm, useQuestionSave } from "@/hooks/useQuestionSave"
import { withBackLocation } from "@/lib/backNavigation"
import { createQuestionIds, MAX_QUESTIONS, moveFormEntry, questionPayload, reorderTarget, sameQuestions, validateQuestions } from "@/lib/questionBuilder"
import { toast } from "@/lib/toast"

function BuilderConfirmation({ title, description, cancel, action, confirm }) {
    return (
        <Dialog open onOpenChange={open => { if (!open) cancel() }}>
            <DialogContent showCloseButton={false}>
                <DialogHeader>
                    <DialogTitle>{title}</DialogTitle>
                    <DialogDescription>{description}</DialogDescription>
                </DialogHeader>
                <DialogFooter>
                    <Button type="button" variant="outline" onClick={cancel}>Cancel</Button>
                    <Button type="button" variant="destructive" onClick={confirm}>{action}</Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    )
}

function useDraftNavigation(shouldWarn, working, signal) {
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
        !working && (!shouldWarn || window.confirm("Discard unsaved questions and log out?"))
    ), [registerLogoutGuard, shouldWarn, working])
    return blocker
}

function BuilderEditor({ initialForm, session, signal }) {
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
                toast.add({ title: result.kind === "loaded" ? "Questions reloaded" : "Questions saved", type: "success" })
                break
            case "confirm":
                setReview({ ...result, request })
                break
            case "cleanup":
                replaceDraft(result.form)
                setReview({ kind: "cleanup" })
                setNotice("The saved questions match this draft. Finish cleanup to confirm all previous results and attempts were cleared.")
                break
            case "retry":
                setReview(null)
                setNotice("The saved questions are unchanged. Review your draft and save again when ready.")
                break
            case "stale":
                setReview({ kind: "stale" })
                setNotice("The form changed while you were editing. Load the latest questions before saving again.")
                break
            case "missing":
                setReview({ kind: "missing" })
                setNotice("This form is no longer available. Your draft is still open.")
                break
            case "unknown":
                setReview({ kind: "unknown", request })
                setNotice("Could not verify the save. Check the saved questions before retrying.")
                break
            default:
                // A definite failure on the no-op cleanup request still leaves cleanup unverified.
                if (review?.kind !== "cleanup") setReview(null)
                setNotice(result.message || "Could not save questions. Your draft is still open.")
                toast.add({ title: "Could not save questions", type: "error" })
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
        else if (result) setNotice("Could not load the latest questions. Your draft is still open.")
    }

    function openTest() {
        navigate(`/forms/${encodeURIComponent(base.id)}/test`, {
            state: withBackLocation(location, { title: base.title, timeToFinish: base.time_to_finish }),
        })
    }

    return (
        <section className="flex h-full flex-col overflow-y-auto [scrollbar-color:var(--border)_transparent]" aria-busy={working}>
            <header className="mx-auto w-full max-w-6xl sticky top-0 z-10 flex flex-wrap items-center justify-between gap-3 bg-background p-2 sm:p-4">
                <div className="min-w-0">
                    <BackButton />
                </div>
                <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
                    <Button type="button" variant="outline" disabled={!canTakeTest} onClick={openTest}>Take test</Button>
                    <Button type="button" onClick={startSave} disabled={!dirty || working || !!review}>
                        {working ? "Working…" : "Save questions"}
                    </Button>
                </div>
            </header>
            <div className="mx-auto w-full max-w-3xl space-y-6 p-2 sm:p-4">
                <div className="space-y-1">
                    <h1 className="text-xl font-semibold">Build questions</h1>
                    <p className="break-words text-base font-medium">{base.title}</p>
                    {base.description && <p className="whitespace-pre-wrap break-words text-sm text-muted-foreground">{base.description}</p>}
                </div>
                {notice && <div className="space-y-2 rounded-md border bg-card p-3 text-sm">
                    <p role="status">{notice}</p>
                    {review?.kind === "stale" && <Button type="button" variant="outline" disabled={working}
                        onClick={() => setReloadConfirm(true)}>Load latest questions</Button>}
                    {review?.kind === "unknown" && <Button type="button" variant="outline" disabled={working}
                        onClick={async () => showOutcome(await check(review.request, base), review.request)}>Check saved questions</Button>}
                    {review?.kind === "cleanup" && <Button type="button" variant="outline" disabled={working} onClick={startSave}>
                        Finish cleanup
                    </Button>}
                </div>}
                {error && !error.questionId && <p role="alert" className="text-sm text-destructive">{error.message}</p>}
                <ol className="space-y-6" aria-label="Questions">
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
                    <Button type="button" size="icon" variant="outline" aria-label="Add question" onClick={addQuestion}
                        disabled={frozen || questions.length >= MAX_QUESTIONS}><Plus /></Button>
                </div>
            </div>
            {blocker.state === "blocked" && !working && <BuilderConfirmation
                title={shouldWarn ? "Discard unsaved questions?" : "Leave question builder?"}
                description={shouldWarn ? "Your draft will be lost if you leave this page." : "The request has finished."}
                action={shouldWarn ? "Discard and leave" : "Leave builder"}
                cancel={blocker.reset} confirm={blocker.proceed} />}
            {blocker.state === "blocked" && working && <Dialog open onOpenChange={open => { if (!open) blocker.reset() }}>
                <DialogContent>
                    <DialogHeader>
                        <DialogTitle>Questions are being checked</DialogTitle>
                        <DialogDescription>Stay on this page while the request finishes.</DialogDescription>
                    </DialogHeader>
                    <DialogFooter><Button type="button" onClick={blocker.reset}>Stay here</Button></DialogFooter>
                </DialogContent>
            </Dialog>}
            {blocker.state !== "blocked" && review?.kind === "confirm" && !working && <BuilderConfirmation
                title="Save and delete existing results?"
                description={`Saving permanently deletes ${review.count} ${review.count === 1 ? "result" : "results"} and invalidates active attempts.`}
                action="Save and delete results" cancel={() => setReview(null)}
                confirm={() => submit({ ...review.request, confirm: true })} />}
            {blocker.state !== "blocked" && reloadConfirm && <BuilderConfirmation title="Load the latest questions?"
                description="Loading replaces your current draft with the saved questions." action="Discard draft and reload"
                cancel={() => setReloadConfirm(false)} confirm={reloadDraft} />}
        </section>
    )
}

function BuilderPage({ id, session }) {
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
            <h1 className="text-xl font-semibold">Build questions</h1>
            {missing ? <p role="alert">This form is unavailable.</p> : detail.isError ? (
                <div className="space-y-2">
                    <p role="alert">Could not load the form.</p>
                    <Button type="button" variant="outline" onClick={() => detail.refetch()}>Retry</Button>
                </div>
            ) : <p role="status">Loading questions…</p>}
        </section>
    )
}

export function QuestionBuilder() {
    const { formId } = useParams()
    const { session } = useUser()
    const id = formId.toLowerCase()
    return <BuilderPage key={`${session.version}:${id}`} id={id} session={session} />
}
