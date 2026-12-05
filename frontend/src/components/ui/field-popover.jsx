import { Popover } from "@base-ui/react/popover"

export function FieldPopover({ title, trigger, open, onOpenChange, children }) {
    return (
        <Popover.Root open={open} onOpenChange={onOpenChange}>
            <Popover.Trigger render={trigger} />
            <Popover.Portal>
                <Popover.Positioner sideOffset={6} align="start" collisionPadding={8} className="z-[60]">
                    <Popover.Popup data-slot="field-popover" className="grid max-h-(--available-height) max-w-[calc(100vw-1rem)] gap-3 overflow-y-auto rounded-lg border bg-popover p-3 text-popover-foreground shadow-md">
                        <Popover.Title className="text-sm font-medium">{title}</Popover.Title>
                        {children}
                    </Popover.Popup>
                </Popover.Positioner>
            </Popover.Portal>
        </Popover.Root>
    )
}
