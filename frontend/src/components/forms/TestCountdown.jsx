import { useTranslation } from "react-i18next"
import { useEffect, useEffectEvent, useImperativeHandle, useRef, useState } from "react"
import { useTimer } from "react-timer-hook"
import { formatTestTime } from "@/lib/formTest"

const wallExpiry = remaining => new Date(Date.now() + Math.max(0, remaining))

export function TestCountdown({ deadlineAt, onExpire, ref }) {
    const { t } = useTranslation()
    const stopped = useRef(false)
    const [initialExpiry] = useState(() => wallExpiry(deadlineAt - performance.now()))
    const { totalMilliseconds, pause, restart } = useTimer({
        expiryTimestamp: initialExpiry,
        interval: 250,
        onExpire: () => checkDeadline(),
    })

    function checkDeadline() {
        if (stopped.current) return
        const remaining = deadlineAt - performance.now()
        if (remaining <= 0) onExpire()
        // Re-anchor the display if the wall clock moved or a background tab delayed a tick.
        else restart(wallExpiry(remaining))
    }

    useImperativeHandle(ref, () => ({
        stop() {
            stopped.current = true
            pause()
        },
    }), [pause])

    const checkOnWake = useEffectEvent(() => {
        if (document.visibilityState === "visible") checkDeadline()
    })
    useEffect(() => {
        const wake = () => checkOnWake()
        wake()
        window.addEventListener("focus", wake)
        document.addEventListener("visibilitychange", wake)
        return () => {
            window.removeEventListener("focus", wake)
            document.removeEventListener("visibilitychange", wake)
        }
    }, [])

    return <p role="timer" aria-label={t("forms:timeRemaining")} className="whitespace-nowrap rounded-md border bg-card px-3 py-1 text-sm font-medium tabular-nums">
        {formatTestTime(Math.max(0, Math.ceil(totalMilliseconds / 1000)))}
    </p>
}
