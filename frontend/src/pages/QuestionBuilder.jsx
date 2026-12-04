import { useLayoutEffect, useState } from "react"
import { Link, useBeforeUnload, useBlocker, useLocation, useOutletContext, useParams } from "react-router-dom"
import { ArrowLeft, Plus, Trash2 } from "lucide-react"
import { QuestionEditor, ReorderControls } from "@/components/forms/QuestionEditor"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { useUser } from "@/context/AuthContext"
import { useFormDetail } from "@/hooks/useFormManagement"
import { readQuestionForm, useQuestionSave } from "@/hooks/useQuestionSave"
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

function BuilderEditor({ initialForm, session, signal, backTo }) {
    const [base, setBase] = useState(initialForm)
    const [questions, setQuestions] = useState(() => questionPayload(initialForm.questions))
    const [activeId, setActiveId] = useState(() => initialForm.questions[0]?.id)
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
    const shouldWarn = dirty || review?.kind === "unknown"
    const blocker = useDraftNavigation(shouldWarn, working, signal)
    const frozen = working || review?.kind === "confirm" || review?.kind === "unknown" || review?.kind === "cleanup"
    const active = questions.find(question => question.id === activeId)

    function replaceDraft(form) {
        const next = questionPayload(form.questions)
        ids.reserve(next)
        setBase(form)
        setQuestions(next)
        setActiveId(current => next.some(question => question.id === current) ? current : next[0]?.id)
        setError(null)
    }

    function edit(next) {
        setQuestions(next)
        setError(null)
    }

    function updateQuestion(question) {
        edit(questions.map(item => item.id === question.id ? question : item))
    }

    function addQuestion() {
        const id = ids.question()
        edit([...questions, {
            id, title: "", input_type: "single_choice", options: [ids.option(id), ids.option(id)], correct_options: [],
        }])
        setActiveId(id)
    }

    function removeQuestion(id, index) {
        const next = questions.filter(question => question.id !== id)
        edit(next)
        if (activeId === id) setActiveId(next[Math.min(index, next.length - 1)]?.id)
    }

    function showOutcome(result, request) {
        if (!result) return
        setReview(null)
        setNotice(null)
        switch (result.kind) {
            case "saved":
            case "loaded":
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
                if (review?.kind === "cleanup") setReview(review)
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
            if (validation.questionId) setActiveId(validation.questionId)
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

    const move = (id, index) => edit(moveFormEntry(questions, id, index))
    return (
        <section className="flex h-full flex-col overflow-y-auto rounded-md border bg-background" aria-busy={working}>
            <header className="sticky top-0 z-10 flex flex-wrap items-center justify-between gap-3 border-b bg-background p-4">
                <div className="min-w-0">
                    <Link to={backTo} className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:underline">
                        <ArrowLeft className="size-4" /> Back to Library
                    </Link>
                    <h1 className="break-words text-xl font-semibold">Build questions</h1>
                    <p className="break-words text-sm text-muted-foreground">{base.title}</p>
                </div>
                <Button type="button" onClick={startSave} disabled={!dirty || working || !!review}>
                    {working ? "Working…" : "Save questions"}
                </Button>
            </header>
            <div className="mx-auto w-full max-w-6xl space-y-4 p-4">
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
                <div className="grid items-start gap-4 md:grid-cols-[minmax(14rem,1fr)_minmax(0,2fr)]">
                    <div className="min-w-0 space-y-3 rounded-md border bg-card p-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                            <h2 className="font-medium">Questions ({questions.length})</h2>
                            <Button type="button" size="sm" variant="outline" onClick={addQuestion}
                                disabled={frozen || questions.length >= MAX_QUESTIONS}><Plus /> Add question</Button>
                        </div>
                        {questions.length === 0 && <p className="text-sm text-muted-foreground">No questions yet.</p>}
                        <ol className="space-y-2">
                            {questions.map((question, index) => (
                                <li key={question.id} className="flex flex-wrap items-center gap-1 rounded-md border p-1"
                                    {...reorderTarget("question", index, move, frozen)}>
                                    <Button type="button" variant={question.id === activeId ? "secondary" : "ghost"}
                                        size="sm" className="min-w-0 flex-1 justify-start" aria-pressed={question.id === activeId}
                                        onClick={() => setActiveId(question.id)}>
                                        <span className="truncate">{index + 1}. {question.title.trim() || "Untitled question"}</span>
                                    </Button>
                                    <div className="ml-auto flex items-center">
                                        <ReorderControls scope="question" id={question.id} index={index} count={questions.length}
                                            label={`question ${index + 1}`} move={move} disabled={frozen} />
                                        <Button type="button" variant="ghost" size="icon-sm" disabled={frozen}
                                            aria-label={`Remove question ${index + 1}`} onClick={() => removeQuestion(question.id, index)}><Trash2 /></Button>
                                    </div>
                                </li>
                            ))}
                        </ol>
                    </div>
                    {active && <QuestionEditor key={active.id} question={active} update={updateQuestion} disabled={frozen}
                        error={error?.questionId === active.id ? error : null}
                        addOption={() => updateQuestion({ ...active, options: [...active.options, ids.option(active.id)] })}
                        moveOption={(id, index) => updateQuestion({ ...active, options: moveFormEntry(active.options, id, index) })} />}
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

function BuilderPage({ id, session, backTo }) {
    const [controller] = useState(() => new AbortController())
    const [signal] = useState(() => AbortSignal.any([controller.signal, session.signal]))
    useLayoutEffect(() => () => controller.abort(), [controller])
    const detail = useFormDetail(id, { signal, load: readQuestionForm })
    const [initialForm, setInitialForm] = useState(null)
    // Start from a fresh read and let the editor own its draft across later cache updates.
    if (!initialForm && detail.isSuccess && detail.isFetchedAfterMount) setInitialForm(detail.data)
    if (initialForm) return <BuilderEditor initialForm={initialForm} session={session} signal={signal} backTo={backTo} />
    const missing = detail.error instanceof Response && [400, 404, 422].includes(detail.error.status)
    return (
        <section className="space-y-4 p-4">
            <Link to={backTo} className="text-sm underline">Back to Library</Link>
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
    const { state } = useLocation()
    const search = typeof state?.librarySearch === "string" && state.librarySearch.startsWith("?") ? state.librarySearch : ""
    const id = formId.toLowerCase()
    return <BuilderPage key={`${session.version}:${id}`} id={id} session={session} backTo={{ pathname: "/library", search }} />
}
