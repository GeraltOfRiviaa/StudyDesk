import { DAY, MINUTE, REMINDER_REFRESH, describeReminders, loadReminderOccurrences, occurrenceReminders } from "./eventReminders.js"
import { createReminderLedger, reminderScheduleKey } from "./reminderLedger.js"
import { isSessionChangePending, readSessionRevision, SESSION_REVISION_KEY } from "./sessionRevision.js"

export const eventScheduleMutationKey = session => ["event-schedule", session.userId, session.version]
export const bulkDeleteMutationKey = session => ["bulk-delete", session.userId, session.version]
export const reminderQueryKey = session => ["event-reminders", session.userId, session.version]

const FIRST_RETRY = 30_000

export function startReminderMonitor({ session, queryClient, loadPage, verifyOwner, present,
    page = window, view = document, browser = navigator, now = Date.now,
    monotonic = () => performance.now(), readRevision = readSessionRevision,
    ledger = createReminderLedger(session.userId, () => page.localStorage),
}) {
    const queryKey = reminderQueryKey(session)
    const scheduleKey = reminderScheduleKey(session.userId)
    let stopped = false
    let timer
    let request
    let delivery
    let nextCheck = -Infinity
    let retry = FIRST_RETRY
    let lastWall = now()
    let lastElapsed = monotonic()
    let queued = false

    function affectsSchedule(mutation) {
        const [kind, userId, version] = mutation.options.mutationKey ?? []
        return userId === session.userId && version === session.version && (
            kind === "event-schedule" || (kind === "bulk-delete" && mutation.state.variables?.items.some(item => item.type === "event"))
        )
    }

    const hasPendingWrite = () => queryClient.isMutating({ predicate: affectsSchedule }) > 0
    const active = () => !stopped && !session.signal.aborted && view.visibilityState === "visible" && browser.onLine !== false
    const mayCheck = () => active() && !isSessionChangePending() && !hasPendingWrite()

    function arm() {
        page.clearTimeout(timer)
        if (!mayCheck() || request) return
        timer = page.setTimeout(tick, Math.min(MINUTE, Math.max(0, nextCheck - now())))
    }

    function tick() {
        const wall = now()
        const elapsed = monotonic()
        // A system clock correction changes wall time independently of elapsed time.
        if (Math.abs((wall - lastWall) - (elapsed - lastElapsed)) > 2_000) nextCheck = -Infinity
        lastWall = wall
        lastElapsed = elapsed
        if (wall >= nextCheck) void check()
        else arm()
    }

    function interrupt({ closeToast = true } = {}) {
        if (request) {
            request.abort()
            request = null
            void queryClient.cancelQueries({ queryKey, exact: true })
        }
        if (delivery && (closeToast || !delivery.shown)) {
            const current = delivery
            delivery = null
            current.controller.abort()
        }
        queued = false
        nextCheck = -Infinity
        arm()
    }

    function wake() {
        lastWall = now()
        lastElapsed = monotonic()
        if (!request) {
            nextCheck = -Infinity
            arm()
        }
    }

    function display(reminders, revision, valid) {
        const canPresent = () => valid() && mayCheck() && readRevision() === revision
        const attempt = async () => {
            if (!canPresent()) return false
            const time = now()
            const delivered = ledger.read(time)
            const due = reminders.filter(item => item.due >= time - DAY && item.due <= time && !delivered.has(item.id))
            if (!due.length) return true
            if (delivery) {
                queued = true
                return true
            }

            const batch = due.length >= 3 ? due : due.slice(0, 1)
            queued = batch.length < due.length
            const current = { controller: new AbortController(), shown: false }
            delivery = current
            const clearDelivery = () => {
                if (delivery !== current) return
                delivery = null
                if (queued && current.shown) wake()
            }
            try {
                const displayed = await present(describeReminders(batch, time), {
                    signal: current.controller.signal,
                    onPresented: () => {
                        const presentedAt = now()
                        if (delivery !== current || !canPresent() ||
                            batch.some(item => item.due > presentedAt || item.due < presentedAt - DAY)) return false
                        ledger.record(batch, presentedAt)
                        current.shown = true
                        return true
                    },
                    onClose: clearDelivery,
                })
                if (!displayed) clearDelivery()
                return displayed
            } catch (error) {
                clearDelivery()
                current.controller.abort()
                throw error
            }
        }

        // Re-read storage under the lock so two tabs cannot record the same delivery.
        if (browser.locks?.request) return browser.locks.request(scheduleKey, { ifAvailable: true }, lock => lock ? attempt() : false)
        // An unfocused fallback tab waits for focus or its regular refresh.
        return view.hasFocus() ? attempt() : true
    }

    async function check() {
        if (request || !mayCheck()) return
        const controller = new AbortController()
        request = controller
        const valid = () => request === controller && !controller.signal.aborted
        const revision = readRevision()
        const startedAt = now()
        try {
            const occurrences = await queryClient.fetchQuery({
                queryKey, staleTime: 0, gcTime: 0, retry: false, networkMode: "always",
                queryFn: async ({ signal }) => {
                    const scope = AbortSignal.any([signal, controller.signal, session.signal, AbortSignal.timeout(FIRST_RETRY)])
                    const verify = async () => {
                        scope.throwIfAborted()
                        await verifyOwner(session.userId, scope)
                        scope.throwIfAborted()
                        if (readRevision() !== revision) throw new Error("Session changed during reminder refresh")
                    }
                    // The cookie is shared across tabs. Verify ownership on both sides of pagination.
                    await verify()
                    const items = await loadReminderOccurrences(loadPage, now(), scope)
                    await verify()
                    return items
                },
            })
            if (!valid()) return
            const time = now()
            const reminders = occurrenceReminders(occurrences)
            const next = reminders.find(reminder => reminder.due > time)?.due ?? Infinity
            nextCheck = Math.min(startedAt + REMINDER_REFRESH, next)
            if (await display(reminders, revision, valid)) retry = FIRST_RETRY
            else if (valid()) throw new Error("Reminder could not be presented")
        } catch {
            if (valid()) {
                nextCheck = now() + retry
                retry = Math.min(REMINDER_REFRESH, retry * 2)
            }
        } finally {
            if (valid()) {
                request = null
                arm()
            }
        }
    }

    function visibility() {
        if (active()) wake()
        else interrupt({ closeToast: false })
    }

    function storage(event) {
        if (event.key === SESSION_REVISION_KEY || event.key === null) interrupt()
        else if (event.key === scheduleKey) interrupt()
    }

    const unsubscribe = queryClient.getMutationCache().subscribe(({ type, action, mutation }) => {
        if (type !== "updated" || !affectsSchedule(mutation)) return
        if (action.type === "pending") interrupt()
        // A failed request may have committed. Verify again after the last relevant write settles.
        if ((action.type === "success" || action.type === "error") && !hasPendingWrite()) {
            void queryClient.invalidateQueries({ queryKey, exact: true, refetchType: "none" })
            try {
                // Identical values do not trigger storage events, even for writes in the same millisecond.
                const suffix = crypto.getRandomValues(new Uint32Array(2)).join("-")
                page.localStorage.setItem(scheduleKey, `${now()}:${suffix}`)
            } catch { /* Other tabs can still refresh on their own timers. */ }
            wake()
        }
    })
    const listeners = [
        [view, "visibilitychange", visibility], [page, "focus", wake], [page, "pageshow", wake],
        [page, "online", visibility], [page, "offline", visibility], [page, "storage", storage],
        [page, SESSION_REVISION_KEY, () => interrupt()],
    ]

    function stop() {
        if (stopped) return
        stopped = true
        interrupt()
        unsubscribe()
        for (const [target, event, handler] of listeners) target.removeEventListener(event, handler)
        session.signal.removeEventListener("abort", stop)
    }

    for (const [target, event, handler] of listeners) target.addEventListener(event, handler)
    session.signal.addEventListener("abort", stop, { once: true })
    if (session.signal.aborted) stop()
    else arm()
    return stop
}
