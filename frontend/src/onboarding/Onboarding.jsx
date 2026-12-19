import { useCallback, useEffect, useRef } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useLocation, useNavigate } from "react-router-dom"
import { useTranslation } from "react-i18next"
import { driver } from "driver.js"
import { checklist } from "driver.js/checklist"
import { getOnboarding, updateOnboarding } from "@/api/onboardingApi"
import { toast } from "@/lib/toast"
import { formatDate } from "@/i18n/regional"
import { buttonVariants } from "@/components/ui/button-variants"
import { OnboardingContext } from "./OnboardingContext"
import { tourActionEvent } from "./tourActions"
import { walkthroughs } from "./walkthroughs"
import "driver.js/dist/driver.css"
import "driver.js/dist/checklist.css"
import "./onboarding.css"

function findTarget(selector) {
    return Array.from(document.querySelectorAll(selector)).find(node =>
        node.getClientRects().length && getComputedStyle(node).visibility === "visible")
}

export function Onboarding({ session, children }) {
    const { t } = useTranslation()
    const navigate = useNavigate()
    const { pathname } = useLocation()
    const queryClient = useQueryClient()
    const progressKey = ["onboarding", session.userId, session.version]
    const progress = useQuery({
        queryKey: progressKey,
        queryFn: ({ signal }) => getOnboarding(AbortSignal.any([signal, session.signal])),
        retry: false,
        staleTime: 0,
        refetchOnWindowFocus: true,
    })
    const { mutateAsync } = useMutation({
        mutationFn: walkthrough => updateOnboarding(walkthrough, session.signal),
        onSuccess: async data => {
            await queryClient.cancelQueries({ queryKey: progressKey })
            if (!session.signal.aborted) {
                queryClient.setQueryData(progressKey, data)
                void queryClient.invalidateQueries({ queryKey: progressKey })
            }
        },
        networkMode: "always",
    })
    const widget = useRef(null)
    const run = useRef(null)
    const visibility = useRef("initial")
    const pending = useRef(false)

    const dismiss = useCallback((reopen = true) => {
        const current = run.current
        run.current = null
        current?.controller.abort()
        current?.driver?.destroy()
        if (reopen && !session.signal.aborted) {
            visibility.current = "open"
            widget.current?.open()
        }
    }, [session])

    useEffect(() => {
        if (!run.current) return
        if (!run.current.paths.has(pathname)) dismiss()
        else run.current.paths = new Set([pathname])
    }, [pathname, dismiss])

    useEffect(() => {
        const stop = () => dismiss(false)
        session.signal.addEventListener("abort", stop)
        return () => {
            session.signal.removeEventListener("abort", stop)
            stop()
        }
    }, [session, dismiss])

    async function start(entry) {
        if (run.current || pending.current || session.signal.aborted) return
        const controller = new AbortController()
        const current = { controller, paths: new Set([pathname]), data: {} }
        run.current = current
        visibility.current = "tour"
        widget.current?.close()
        try {
            const steps = await entry.plan(current.data, controller.signal)
            controller.signal.throwIfAborted()
            const go = path => {
                if (!path) return
                current.paths.add(path.split("?")[0])
                navigate(path)
            }
            function enter(index) {
                go(steps[index].path?.(current.data))
                tour.moveTo(index)
            }
            async function advance(index) {
                if (controller.signal.aborted || pending.current || tour.getActiveIndex() !== index) return
                if (index + 1 < steps.length) {
                    enter(index + 1)
                    return
                }
                pending.current = true
                try {
                    if (entry.verify && !await entry.verify(current.data, controller.signal)) {
                        tour.nudge(t("onboarding:requirementsMissing"))
                        return
                    }
                    controller.signal.throwIfAborted()
                    // Finish is separate from application writes and can be retried if progress fails to save.
                    const saved = await mutateAsync(entry.id)
                    if (run.current !== current) return
                    const allDone = walkthroughs.every(({ id }) => saved.completed.includes(id))
                    dismiss(!allDone || progress.data.completed.includes(entry.id))
                    if (allDone && !progress.data.completed.includes(entry.id)) visibility.current = "closed"
                } catch {
                    if (!controller.signal.aborted) tour.nudge(t("onboarding:saveFailed"))
                } finally {
                    pending.current = false
                }
            }
            const motion = !window.matchMedia("(prefers-reduced-motion: reduce)").matches
            const tour = driver({
                animate: motion,
                smoothScroll: motion,
                allowPageInteraction: true,
                allowKeyboardControl: false,
                focus: "none",
                overlayColor: "var(--studydesk-tour-overlay)",
                overlayOpacity: 1,
                overlayClickBehavior: "none",
                popoverClass: "studydesk-tour",
                waitForElement: 20000,
                // React can replace a control just after a click or confirmed write.
                waitForRemovedElement: 500,
                onElementMissing: (_, __, { cause, index }) => {
                    if (controller.signal.aborted || (cause === "removed" && tour.getActiveIndex() !== index)) return false
                    toast.add({ title: t("onboarding:targetMissing"), type: "error" })
                    dismiss()
                    return false
                },
                nextBtnText: t("onboarding:next"),
                prevBtnText: t("shared:back"),
                doneBtnText: t("onboarding:finish"),
                closeBtnLabel: t("onboarding:exit"),
                onDestroyed: () => { if (run.current === current) dismiss() },
                onPopoverRender: (popover, { index }) => {
                    if (!steps[index]) return
                    // Driver accepts HTML descriptions. Use textContent for user-created titles.
                    popover.description.textContent = t(`onboarding:steps.${steps[index].text}`, {
                        noteTitle: current.data.note?.title ?? "",
                        fileTitle: current.data.file?.title ?? "",
                        formTitle: current.data.form?.title ?? "",
                        eventDate: current.data.event?.date
                            ? formatDate(current.data.event.date, { dateStyle: "long", timeZone: "UTC" })
                            : "",
                    })
                    if (!steps[index]?.modal) return
                    // Keep the tour controls inside the dialog's focus scope.
                    const dialog = findTarget(steps[index].target(current.data))?.closest('[data-slot="dialog-content"]')
                    if (dialog) {
                        popover.wrapper.classList.add("studydesk-tour-in-dialog")
                        popover.wrapper.setAttribute("role", "region")
                        dialog.prepend(popover.wrapper)
                    }
                },
                steps: steps.map((step, index) => {
                    const previous = steps[index - 1]
                    const canGoBack = previous && !previous.action && !previous.click && !step.path &&
                        previous.modal === step.modal
                    return {
                        element: step.target ? () => findTarget(step.target(current.data)) : undefined,
                        onHighlightStarted: step.arrivesAt
                            ? () => current.paths.add(step.arrivesAt(current.data)) : undefined,
                        advanceOn: step.click ? "click" : undefined,
                        ...(step.click && { advanceDelay: 100 }),
                        popover: {
                            title: t(`onboarding:walkthroughs.${entry.id}.title`),
                            description: t(`onboarding:steps.${step.text}`),
                            showButtons: ["close", ...(canGoBack ? ["previous"] : []),
                                ...(!step.action && !step.click ? ["next"] : [])],
                            onNextClick: () => advance(index),
                            onDoneClick: () => advance(index),
                            onPrevClick: () => enter(index - 1),
                        },
                    }
                }),
            })
            current.driver = tour
            window.addEventListener("keydown", event => {
                if (event.key !== "Escape" || event.defaultPrevented) return
                // Open menus and application dialogs keep their own Escape behavior.
                if (document.querySelector('[data-slot="dialog-content"], [role="menu"], [role="listbox"]')) return
                dismiss()
            }, { signal: controller.signal })
            window.addEventListener(tourActionEvent, event => {
                const index = tour.getActiveIndex()
                const step = steps[index]
                if (step?.action !== event.detail.action || !step.accept(event.detail.detail, current.data)) return
                void advance(index)
            }, { signal: controller.signal })
            go(steps[0].path?.(current.data))
            tour.drive()
        } catch {
            if (!controller.signal.aborted) {
                toast.add({ title: t("onboarding:loadFailed"), type: "error" })
                dismiss()
            }
        }
    }

    function open() {
        if (run.current) return
        visibility.current = "open"
        if (widget.current) {
            widget.current.open()
            document.querySelector(".studydesk-checklist .driver-checklist-close-btn")?.focus()
            void progress.refetch()
        } else if (progress.isError) {
            void progress.refetch().then(result => {
                if (result.isError && !session.signal.aborted) toast.add({ title: t("onboarding:loadFailed"), type: "error" })
            })
        }
    }

    // Keep callbacks current without rebuilding the checklist during route transitions.
    const handlers = useRef(null)
    useEffect(() => {
        handlers.current = { start, skip: async () => {
            if (pending.current) return
            pending.current = true
            try {
                await mutateAsync(null)
                visibility.current = "closed"
                widget.current?.close()
            } catch {
                if (!session.signal.aborted) toast.add({ title: t("onboarding:saveFailed"), type: "error" })
            } finally {
                pending.current = false
            }
        } }
    })

    const data = progress.data
    useEffect(() => {
        if (!data) return
        const translateCompleted = () => {
            document.querySelectorAll(".studydesk-checklist .driver-checklist-item-done .driver-checklist-sr-only")
                .forEach(node => { node.textContent = ` (${t("onboarding:completed")})` })
        }
        const instance = checklist({
            id: "studydesk-onboarding",
            className: "studydesk-checklist",
            position: "bottom-left",
            title: t("onboarding:title"),
            description: t("onboarding:description"),
            launcher: false,
            completed: data.completed,
            progressText: t("onboarding:progress", { done: "{{done}}", total: "{{total}}" }),
            items: walkthroughs.map(entry => ({
                id: entry.id,
                title: t(`onboarding:walkthroughs.${entry.id}.title`),
                description: t(`onboarding:walkthroughs.${entry.id}.description`),
                // Driver's action items otherwise auto-complete when clicked.
                completeWhen: () => false,
                action: () => handlers.current?.start(entry),
            })),
            onEvent: ({ type }) => {
                if (type === "opened") translateCompleted()
                if (type !== "closed" || run.current) return
                visibility.current = "closed"
            },
        })
        widget.current = instance
        instance.show()
        const root = document.querySelector(".studydesk-checklist")
        root.querySelector(".driver-checklist-close-btn").setAttribute("aria-label", t("onboarding:close"))
        translateCompleted()
        if (!data.skipped && data.completed.length < walkthroughs.length) {
            const skip = document.createElement("button")
            skip.type = "button"
            skip.className = buttonVariants({
                variant: "ghost",
                size: "sm",
                className: "studydesk-checklist-skip ms-auto me-3 mb-3 flex w-fit text-muted-foreground",
            })
            skip.textContent = t("onboarding:skip")
            skip.addEventListener("click", async () => {
                skip.disabled = true
                await handlers.current?.skip()
                skip.disabled = false
            })
            root.querySelector(".driver-checklist-panel").appendChild(skip)
        }
        if (visibility.current === "initial") {
            visibility.current = !data.skipped && data.completed.length < walkthroughs.length ? "auto" : "closed"
        }
        if (visibility.current === "open" ||
            (visibility.current === "auto" && !data.skipped && data.completed.length < walkthroughs.length)) instance.open()
        return () => {
            // Driver fires "closed" during teardown. Preserve the user's open intent across refetches.
            const previousVisibility = visibility.current
            instance.hide()
            visibility.current = previousVisibility
            widget.current = null
        }
    }, [data, session, t])

    return <OnboardingContext.Provider value={open}>{children}</OnboardingContext.Provider>
}
