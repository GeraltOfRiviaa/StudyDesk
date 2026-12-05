import { useLayoutEffect, useRef, useState } from "react"
import { Link, useBeforeUnload, useBlocker, useLocation, useOutletContext, useParams } from "react-router-dom"
import { TestCountdown } from "@/components/forms/TestCountdown"
import { TestQuestionnaire } from "@/components/forms/TestQuestionnaire"
import { BackButton } from "@/components/ui/BackButton"
import { FormResultReview } from "@/components/forms/FormResultReview"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { useUser } from "@/context/AuthContext"
import { useTestAttempt } from "@/hooks/useTestAttempt"
import { formatTestTime } from "@/lib/formTest"
import { withBackLocation } from "@/lib/backNavigation"

const workingStages = ["starting", "submitting", "abandoning"]
const guardedStages = [...workingStages, "active", "uncertain"]

function TestPrompt({ title, description, cancel, action, confirm }) {
    return (
        <Dialog open onOpenChange={open => { if (!open) cancel?.() }}>
            <DialogContent showCloseButton={false}>
                <DialogHeader>
                    <DialogTitle>{title}</DialogTitle>
                    <DialogDescription>{description}</DialogDescription>
                </DialogHeader>
                {cancel && <DialogFooter>
                    <Button type="button" variant="outline" onClick={cancel}>{confirm ? "Cancel" : "Stay here"}</Button>
                    {confirm && <Button type="button" onClick={confirm}>{action}</Button>}
                </DialogFooter>}
            </DialogContent>
        </Dialog>
    )
}

function TestPage({ id, session, location }) {
    const { title, timeToFinish } = location.state ?? {}
    const { state, signal, getStage, begin, select, submit, discard, restart } = useTestAttempt(id, session)
    const timer = useRef(null)
    const [submitPrompt, setSubmitPrompt] = useState(null)
    const registerLogoutGuard = useOutletContext()
    const { stage, attempt, selections, deadlineAt } = state
    const working = workingStages.includes(stage)
    const blocker = useBlocker(({ currentLocation, nextLocation }) =>
        !signal.aborted && currentLocation.pathname !== nextLocation.pathname && guardedStages.includes(getStage()))

    useBeforeUnload(event => {
        if (signal.aborted || !guardedStages.includes(getStage())) return
        event.preventDefault()
        event.returnValue = true
    })
    useLayoutEffect(() => registerLogoutGuard(() => {
        const current = getStage()
        if (workingStages.includes(current)) return false
        if (current !== "active" && current !== "uncertain") return true
        const message = current === "active"
            ? "Discard this test attempt and log out?"
            : "This result may already be saved. Stop checking and log out?"
        if (!window.confirm(message)) return false
        return discard(() => timer.current?.stop())
    }), [discard, getStage, registerLogoutGuard])

    function submitNow(source) {
        setSubmitPrompt(null)
        void submit(source)
    }

    function requestSubmit() {
        if (getStage() !== "active") return
        if (deadlineAt !== null && performance.now() >= deadlineAt) {
            submitNow("timer")
            return
        }
        const blanks = attempt.questions.filter(question => !selections[question.id]?.length).length
        if (blanks) setSubmitPrompt(blanks)
        else submitNow("manual")
    }

    async function leave() {
        const current = getStage()
        if (workingStages.includes(current)) return
        if (current === "active" || current === "uncertain") {
            if (!await discard(() => timer.current?.stop())) return
        }
        if (!signal.aborted) blocker.proceed()
    }

    return (
        <section data-form-scroll className="h-full overflow-y-auto [scrollbar-color:var(--border)_transparent]" aria-busy={working}>
            <div className="mx-auto flex min-h-full max-w-3xl flex-col gap-4 p-2 sm:p-6">
                <header className="sticky top-0 z-10 flex flex-wrap items-center justify-between gap-2 bg-background pb-3">
                    <BackButton />
                    {stage === "active" ? <div className="ml-auto flex items-center gap-2">
                        {deadlineAt !== null && <TestCountdown ref={timer} deadlineAt={deadlineAt} onExpire={() => submitNow("timer")} />}
                        <Button type="button" onClick={requestSubmit}>Submit</Button>
                    </div> : stage === "complete" && (
                        <Button variant="outline" nativeButton={false}
                            render={<Link to={`/forms/${encodeURIComponent(id)}/results`}
                                state={withBackLocation(location, { title: state.title })} />}>
                            View results
                        </Button>
                    )}
                </header>
                {stage !== "active" && stage !== "complete" &&
                    <h1 className="break-words text-xl font-semibold">{attempt?.title ?? state.title ?? title ?? "Take test"}</h1>}
                {(stage === "ready" || stage === "ended") && <div className="space-y-3 rounded-md border bg-card p-4">
                    {state.message && <p role="alert" className="text-sm">{state.message}</p>}
                    {stage === "ready" && typeof timeToFinish === "number" &&
                        <p className="text-sm">Time limit {formatTestTime(timeToFinish)}. The clock starts when you begin.</p>}
                    <Button type="button" onClick={() => begin()}>{stage === "ended" ? "Start a new attempt" : "Begin test"}</Button>
                </div>}
                {stage === "starting" && <p role="status">Starting test…</p>}
                {stage === "submitting" && <p role="status">Submitting answers…</p>}
                {stage === "abandoning" && <p role="status">Discarding attempt…</p>}
                {stage === "active" && (
                    <div className="my-auto py-3">
                        <TestQuestionnaire key={attempt.attempt_id} questions={attempt.questions} selections={selections}
                            select={select} onSubmit={requestSubmit} />
                    </div>
                )}
                {stage === "uncertain" && <div className="space-y-3 rounded-md border bg-card p-4">
                    <p role="alert">Could not confirm submission. Retry to check or save the same answers.</p>
                    <Button type="button" onClick={() => submitNow("retry")}>Retry submission</Button>
                </div>}
                {stage === "complete" && <FormResultReview result={state.result} heading="Test complete" retry={<Button type="button" onClick={restart}>Try again</Button>} />}
            </div>
            {blocker.state === "blocked" && stage === "abandoning" && <TestPrompt title="Discarding attempt"
                description="Returning once the request finishes." />}
            {blocker.state === "blocked" && working && stage !== "abandoning" && <TestPrompt title="Test request in progress"
                description="Wait for the request to finish before leaving." cancel={blocker.reset} />}
            {blocker.state === "blocked" && !working && <TestPrompt
                title={stage === "active" ? "Discard this test attempt?" : "Leave this test?"}
                description={stage === "active" ? "Your answers will be discarded."
                    : stage === "uncertain" ? "Your result may already be saved. Leaving ends the option to retry this submission here."
                    : "The request has finished."}
                cancel={blocker.reset} action={stage === "active" ? "Discard and leave" : "Leave test"} confirm={leave} />}
            {blocker.state !== "blocked" && stage === "active" && submitPrompt !== null && <TestPrompt
                title="Submit test?" description={`${submitPrompt} ${submitPrompt === 1 ? "question is" : "questions are"} unanswered.`}
                cancel={() => setSubmitPrompt(null)} action="Submit test" confirm={() => submitNow("manual")} />}
        </section>
    )
}

export function FormTest() {
    const { formId } = useParams()
    const { session } = useUser()
    const location = useLocation()
    const id = formId.toLowerCase()
    return <TestPage key={`${session.version}:${id}`} id={id} session={session} location={location} />
}
