import { formatDate } from "@/i18n/regional"
import { useTranslation } from "react-i18next"
import { CartesianGrid, Line, LineChart, XAxis, YAxis } from "recharts"
import { ChartContainer, ChartTooltip, ChartTooltipContent } from "@/components/ui/chart"
import { formatResultDate, formatResultScore } from "@/lib/formResults"

const axisTick = { fill: "var(--muted-foreground)" }

export default function ScoreProgression({ attempts }) {
    const { t } = useTranslation()
    const chartConfig = { score: { label: t("forms:score"), color: "var(--chart-3)" } }
    const first = attempts[0]
    const last = attempts.at(-1)
    const dates = new Map(attempts.map(({ id, time }) => [id, time]))

    return (
        <figure className="min-w-0 space-y-2">
            <figcaption className="font-medium">{t("forms:scoreProgression")}</figcaption>
            <p className="sr-only">
                {t("forms:scoreRange", { first: formatResultScore(first.score), last: formatResultScore(last.score) })}
            </p>
            <ChartContainer config={chartConfig} className="h-52 w-full">
                <LineChart accessibilityLayer title={t("forms:scoreProgression")} data={attempts} margin={{ left: 0, right: 12, top: 10 }}>
                    <CartesianGrid vertical={false} />
                    {/* Each ID gets a position, so attempts with equal timestamps still have separate tooltips. */}
                    <XAxis dataKey="id" tickFormatter={id => dates.has(id) ? formatDate(dates.get(id), { month: "short", day: "numeric" }) : ""} tickLine={false}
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
