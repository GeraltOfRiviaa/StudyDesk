import { useEffect, useRef } from "react"
import { formatResultDate, formatResultScore } from "@/lib/formResults"

function ScoreProgression({ attempts }) {
    const canvasRef = useRef(null)
    const first = attempts[0]
    const last = attempts.at(-1)

    useEffect(() => {
        const canvas = canvasRef.current
        const context = canvas.getContext("2d")
        if (!context) return

        function draw() {
            const { width, height } = canvas.getBoundingClientRect()
            if (!width || !height) return
            const ratio = window.devicePixelRatio || 1
            canvas.width = Math.round(width * ratio)
            canvas.height = Math.round(height * ratio)
            context.setTransform(ratio, 0, 0, ratio, 0, 0)
            const inset = 4
            const plotWidth = width - 2 * inset
            const plotHeight = height - 2 * inset
            const range = last.time - first.time
            // Equal timestamps fall back to attempt order when there is no time span to plot.
            const position = (attempt, index) => range ? (attempt.time - first.time) / range
                : attempts.length === 1 ? 0.5 : index / (attempts.length - 1)
            const x = (attempt, index) => inset + position(attempt, index) * plotWidth
            const y = attempt => inset + (1 - attempt.score / 100) * plotHeight
            context.strokeStyle = context.fillStyle = getComputedStyle(canvas).color

            context.globalAlpha = 0.2
            context.beginPath()
            for (const fraction of [0, 0.5, 1]) {
                const level = inset + fraction * plotHeight
                context.moveTo(inset, level)
                context.lineTo(width - inset, level)
            }
            context.stroke()

            context.globalAlpha = 1
            context.lineWidth = 2
            context.beginPath()
            attempts.forEach((attempt, index) => {
                if (index === 0) context.moveTo(x(attempt, index), y(attempt))
                else context.lineTo(x(attempt, index), y(attempt))
            })
            context.stroke()
            if (attempts.length <= 60) {
                attempts.forEach((attempt, index) => {
                    context.beginPath()
                    context.arc(x(attempt, index), y(attempt), 3, 0, 2 * Math.PI)
                    context.fill()
                })
            }
        }

        draw()
        const resize = new ResizeObserver(draw)
        const theme = new MutationObserver(draw)
        resize.observe(canvas)
        theme.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] })
        return () => {
            resize.disconnect()
            theme.disconnect()
        }
    }, [attempts, first.time, last.time])

    return (
        <figure className="space-y-2">
            <figcaption className="font-medium">Score progression</figcaption>
            <p className="sr-only">
                First attempt scored {formatResultScore(first.score)}. Latest attempt scored {formatResultScore(last.score)}.
                Individual dates and scores are available in attempt history.
            </p>
            <div className="flex items-stretch gap-2">
                <div aria-hidden="true" className="flex flex-col justify-between text-xs text-muted-foreground">
                    <span>100%</span><span>50%</span><span>0%</span>
                </div>
                <canvas aria-hidden="true" ref={canvasRef} className="h-36 min-w-0 flex-1 text-primary" />
            </div>
            <div aria-hidden="true" className="flex flex-wrap justify-between gap-2 text-xs text-muted-foreground">
                <time dateTime={first.created_at}>{formatResultDate(first.created_at)}</time>
                {last.time !== first.time && <time dateTime={last.created_at}>{formatResultDate(last.created_at)}</time>}
            </div>
        </figure>
    )
}

export function FormResultStatistics({ statistics }) {
    return (
        <section className="space-y-4 rounded-md border bg-card p-4 sm:p-6">
            <h2 className="text-lg font-semibold">Statistics</h2>
            <dl className="grid gap-3 text-sm sm:grid-cols-3">
                <div><dt className="text-muted-foreground">Attempt count</dt><dd className="font-medium">{statistics.count}</dd></div>
                <div><dt className="text-muted-foreground">Average score</dt><dd className="font-medium">{formatResultScore(statistics.average)}</dd></div>
                <div><dt className="text-muted-foreground">Best score</dt><dd className="font-medium">{formatResultScore(statistics.best)}</dd></div>
            </dl>
            <ScoreProgression attempts={statistics.progression} />
        </section>
    )
}
