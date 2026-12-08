import { Select as SelectPrimitive } from "@base-ui/react/select"
import { Check, ChevronDown } from "lucide-react"
import { cn } from "cn"
import { Button } from "@/components/ui/button"

const Select = SelectPrimitive.Root
const SelectValue = SelectPrimitive.Value

function SelectTrigger({ className, children, ...props }) {
    return (
        <SelectPrimitive.Trigger render={<Button variant="ghost" size="sm" />}
            className={cn("justify-between px-1.5", className)} {...props}>
            {children}
            <SelectPrimitive.Icon><ChevronDown /></SelectPrimitive.Icon>
        </SelectPrimitive.Trigger>
    )
}

function SelectContent({ children, ...props }) {
    return (
        <SelectPrimitive.Portal>
            <SelectPrimitive.Positioner align="start" alignItemWithTrigger={false} sideOffset={4} className="z-[60]">
                <SelectPrimitive.Popup className="min-w-(--anchor-width) rounded-lg border bg-popover text-popover-foreground shadow-md">
                    <SelectPrimitive.List className="max-h-[min(18rem,var(--available-height))] overflow-y-auto p-1" {...props}>
                        {children}
                    </SelectPrimitive.List>
                </SelectPrimitive.Popup>
            </SelectPrimitive.Positioner>
        </SelectPrimitive.Portal>
    )
}

function SelectItem({ children, ...props }) {
    return (
        <SelectPrimitive.Item className="flex items-center justify-between gap-2 rounded-md px-2 py-1.5 text-sm outline-none select-none data-highlighted:bg-accent data-highlighted:text-accent-foreground" {...props}>
            <SelectPrimitive.ItemText>{children}</SelectPrimitive.ItemText>
            <SelectPrimitive.ItemIndicator><Check className="size-4" aria-hidden="true" /></SelectPrimitive.ItemIndicator>
        </SelectPrimitive.Item>
    )
}

export { Select, SelectContent, SelectItem, SelectTrigger, SelectValue }
