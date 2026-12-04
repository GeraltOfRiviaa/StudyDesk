import { DialogTitle } from "@/components/ui/dialog"
import { Skeleton } from "@/components/ui/skeleton"
import { Button } from "@/components/ui/button"

export function ItemDetailsState({ label, loading, error, onRetry, children }) {
    if (error) {
        const message = `Could not load ${label}`
        return (
            <>
                <DialogTitle className="sr-only">{message}</DialogTitle>
                <p role="alert">{message}</p>
                {onRetry && <Button type="button" variant="outline" size="sm" className="self-start" onClick={onRetry}>Retry</Button>}
            </>
        )
    }

    if (loading) {
        return (
            <>
                <DialogTitle className="sr-only">Loading {label}</DialogTitle>
                <div className="flex flex-col gap-2">
                    <Skeleton className="h-6 w-24" />
                    <Skeleton className="h-4 w-full" />
                    <Skeleton className="h-4 w-3/4" />
                    <Skeleton className="h-40 w-full" />
                </div>
            </>
        )
    }

    return children
}
