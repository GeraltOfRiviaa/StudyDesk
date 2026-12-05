import { CartesianGrid, Line, LineChart, XAxis, YAxis } from "recharts"
import { ChartContainer, ChartTooltip, ChartTooltipContent } from "@/components/ui/chart"
import { formatResultDate, formatResultScore } from "@/lib/formResults"

const chartConfig = { score: { label: "Score", color: "var(--chart-3)" } }
const dateTick = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" })
const axisTick = { fill: "var(--muted-foreground)" }

export default function ScoreProgression({ attempts }) {
    const first = attempts[0]
    const last = attempts.at(-1)
    const dates = new Map(attempts.map(({ id, time }) => [id, time]))

    return (
        <figure className="min-w-0 space-y-2">
            <figcaption className="font-medium">Score progression</figcaption>
            <p className="sr-only">
                First attempt scored {formatResultScore(first.score)}. Latest attempt scored {formatResultScore(last.score)}.
                Individual dates and scores are available in attempt history.
            </p>
            <ChartContainer config={chartConfig} className="h-52 w-full">
                <LineChart accessibilityLayer title="Score progression" data={attempts} margin={{ left: 0, right: 12, top: 10 }}>
                    <CartesianGrid vertical={false} />
                    {/* Each ID gets a position, so attempts with equal timestamps still have separate tooltips. */}
                    <XAxis dataKey="id" tickFormatter={id => dates.has(id) ? dateTick.format(dates.get(id)) : ""} tickLine={false}
                        tick={axisTick} axisLine={false} tickMargin={8} minTickGap={20} padding={{ left: 10, right: 10 }} />
                    <YAxis domain={[0, 100]} ticks={[0, 25, 50, 75, 100]} width={42} allowDecimals={false}
                        tick={axisTick} tickFormatter={formatResultScore} tickLine={false} axisLine={false} />
                    <ChartTooltip content={<ChartTooltipContent
                        labelFormatter={(_label, entries) => {
                            const { created_at } = entries[0]?.payload ?? {}
                            return created_at ? formatResultDate(created_at) : null
                        }}
                        formatter={formatResultScore} />} />
                    <Line type="linear" dataKey="score" stroke="var(--color-score)" strokeWidth={2}
                        dot={attempts.length <= 60} activeDot={{ r: 5 }} isAnimationActive={false} />
                </LineChart>
            </ChartContainer>
        </figure>
    )
}
