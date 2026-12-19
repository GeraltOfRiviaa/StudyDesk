import { useTranslation } from "react-i18next"
import { useLayoutEffect, useRef, useState } from "react"
import { Link, useBeforeUnload, useBlocker, useLocation, useOutletContext, useParams } from "react-router-dom"
import { TestCountdown } from "@/components/forms/TestCountdown"
import { TestQuestionnaire } from "@/components/forms/TestQuestionnaire"
import { BackButton } from "@/components/buttons/BackButton"
import { FormResultReview } from "@/components/forms/FormResultReview"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { useUser } from "@/context/AuthContext"
import { useTestAttempt } from "@/hooks/useTestAttempt"
import { formatTestTime } from "@/lib/formTest"
import { withBackLocation } from "@/lib/backNavigation"
import { reportTourAction } from "@/onboarding/tourActions"

const workingStages = ["starting", "submitting", "abandoning"]
const guardedStages = [...workingStages, "active", "uncertain"]

function TestPrompt({ title, description, cancel, action, confirm }) {
    const { t } = useTranslation()
    return (
        <Dialog open onOpenChange={open => { if (!open) cancel?.() }}>
            <DialogContent showCloseButton={false}>
                <DialogHeader>
                    <DialogTitle>{title}</DialogTitle>
                    <DialogDescription>{description}</DialogDescription>
                </DialogHeader>
                {cancel && <DialogFooter>
                    <Button type="button" variant="outline" onClick={cancel}>{confirm ? t("shared:cancel") : t("forms:stayHere")}</Button>
                    {confirm && <Button type="button" onClick={confirm}>{action}</Button>}
                </DialogFooter>}
            </DialogContent>
        </Dialog>
    )
}

function TestPage({ id, session, location }) {
    const { t } = useTranslation()
    const { title, timeToFinish } = location.state ?? {}
    const { state, signal, getStage, begin, select, submit, discard, restart } = useTestAttempt(id, session)
    const timer = useRef(null)
    const [submitPrompt, setSubmitPrompt] = useState(null)
    const registerLogoutGuard = useOutletContext()
    const { stage, attempt, selections, deadlineAt } = state
    const working = workingStages.includes(stage)
    useLayoutEffect(() => {
        if (stage === "complete") reportTourAction("attempt-submitted", id)
    }, [stage, id])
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
            ? t("forms:discardAttemptLogout")
            : t("forms:unconfirmedLogout")
        if (!window.confirm(message)) return false
        return discard(() => timer.current?.stop())
    }), [discard, getStage, registerLogoutGuard, t])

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
        <section data-form-scroll data-tour="form-test" className="h-full overflow-y-auto [scrollbar-color:var(--border)_transparent]" aria-busy={working}>
            <div className="mx-auto flex min-h-full max-w-3xl flex-col gap-4 p-2 sm:p-6">
                <header className="sticky top-0 z-10 flex flex-wrap items-center justify-between gap-2 bg-background pb-3">
                    <BackButton />
                    {stage === "active" ? <div className="ml-auto flex items-center gap-2">
                        {deadlineAt !== null && <TestCountdown ref={timer} deadlineAt={deadlineAt} onExpire={() => submitNow("timer")} />}
                        <Button type="button" onClick={requestSubmit}>{t("forms:submit")}</Button>
                    </div> : stage === "complete" && (
                        <Button variant="outline" nativeButton={false}
                            render={<Link to={`/forms/${encodeURIComponent(id)}/results`}
                                state={withBackLocation(location, { title: state.title })} />}>
                            {t("forms:viewResults")}
                        </Button>
                    )}
                </header>
                {stage !== "active" && stage !== "complete" &&
                    <h1 className="break-words text-xl font-semibold">{attempt?.title ?? state.title ?? title ?? t("forms:takeTest")}</h1>}
                {(stage === "ready" || stage === "ended") && <div className="space-y-3 rounded-md border bg-card p-4">
                    {state.message && <p role="alert" className="text-sm">{state.message}</p>}
                    {stage === "ready" && typeof timeToFinish === "number" &&
                        <p className="text-sm">{t("forms:timeLimitHint", { time: formatTestTime(timeToFinish) })}</p>}
                    <Button type="button" data-tour="test-begin" onClick={() => begin()}>{stage === "ended" ? t("forms:newAttempt") : t("forms:beginTest")}</Button>
                </div>}
                {stage === "starting" && <p role="status">{t("forms:startingTest")}</p>}
                {stage === "submitting" && <p role="status">{t("forms:submittingAnswers")}</p>}
                {stage === "abandoning" && <p role="status">{t("forms:discardingAttempt")}</p>}
                {stage === "active" && (
                    <div className="my-auto py-3">
                        <TestQuestionnaire key={attempt.attempt_id} questions={attempt.questions} selections={selections}
                            select={select} onSubmit={requestSubmit} />
                    </div>
                )}
                {stage === "uncertain" && <div className="space-y-3 rounded-md border bg-card p-4">
                    <p role="alert">{t("forms:submitUnconfirmed")}</p>
                    <Button type="button" onClick={() => submitNow("retry")}>{t("forms:retrySubmission")}</Button>
                </div>}
                {stage === "complete" && <FormResultReview result={state.result} heading={t("forms:testComplete")} retry={<Button type="button" onClick={restart}>{t("forms:retry")}</Button>} />}
            </div>
            {blocker.state === "blocked" && stage === "abandoning" && <TestPrompt title={t("forms:discardingAttemptTitle")}
                description={t("forms:returnAfterRequest")} />}
            {blocker.state === "blocked" && working && stage !== "abandoning" && <TestPrompt title={t("forms:requestInProgress")}
                description={t("forms:waitForRequest")} cancel={blocker.reset} />}
            {blocker.state === "blocked" && !working && <TestPrompt
                title={stage === "active" ? t("forms:confirmDiscardAttempt") : t("forms:confirmLeaveTest")}
                description={stage === "active" ? t("forms:answersDiscarded")
                    : stage === "uncertain" ? t("forms:leaveAfterUncertain")
                    : t("forms:requestFinished")}
                cancel={blocker.reset} action={stage === "active" ? t("forms:discardAndLeave") : t("forms:leaveTest")} confirm={leave} />}
            {blocker.state !== "blocked" && stage === "active" && submitPrompt !== null && <TestPrompt
                title={t("forms:confirmSubmitTest")} description={t("forms:unansweredCount", { count: submitPrompt })}
                cancel={() => setSubmitPrompt(null)} action={t("forms:submitTest")} confirm={() => submitNow("manual")} />}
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
