// Adapted from the shadcn/ui Base Chart for StudyDesk's JSX setup and theme tokens.
// https://ui.shadcn.com/docs/components/base/chart
import { createContext, useContext } from "react"
import { ResponsiveContainer, Tooltip as ChartTooltip } from "recharts"
import { cn } from "cn"

const ChartContext = createContext(null)

function ChartContainer({ config, children, className, style, ...props }) {
    const seriesColors = Object.fromEntries(Object.entries(config)
        .filter(([, series]) => series.color)
        .map(([key, { color }]) => [`--color-${key}`, color]))
    return (
        <ChartContext.Provider value={config}>
            <div data-slot="chart" className={cn(
                "flex aspect-video min-w-0 justify-center text-xs [&_.recharts-cartesian-grid_line]:stroke-border [&_.recharts-tooltip-cursor]:stroke-border",
                className,
            )} style={{ ...seriesColors, ...style }} {...props}>
                <ResponsiveContainer initialDimension={{ width: 320, height: 200 }}>{children}</ResponsiveContainer>
            </div>
        </ChartContext.Provider>
    )
}

function ChartTooltipContent({ active, payload, label, labelFormatter, formatter, className }) {
    const config = useContext(ChartContext)
    if (!active || !payload?.length) return null
    const heading = labelFormatter ? labelFormatter(label, payload) : label

    return (
        <div data-slot="chart-tooltip" className={cn("min-w-32 space-y-1.5 rounded-md border bg-popover px-3 py-2 text-xs text-popover-foreground shadow-sm", className)}>
            {heading != null && <p className="font-medium">{heading}</p>}
            {payload.map(({ dataKey, name, value, color }) => (
                <div key={dataKey ?? name} className="flex items-center gap-2">
                    <span aria-hidden="true" className="size-2.5 rounded-sm" style={{ backgroundColor: color }} />
                    <span className="flex-1 text-muted-foreground">{config?.[dataKey]?.label ?? name}</span>
                    <span className="font-medium tabular-nums">{formatter ? formatter(value, name) : value}</span>
                </div>
            ))}
        </div>
    )
}

export { ChartContainer, ChartTooltip, ChartTooltipContent }
