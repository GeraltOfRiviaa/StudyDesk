import { useTranslation } from "react-i18next"
import { DialogTitle } from "@/components/ui/dialog"
import { Skeleton } from "@/components/ui/skeleton"
import { Button } from "@/components/ui/button"

export function ItemDetailsState({ label, loading, error, onRetry, children }) {
    const { t } = useTranslation()
    if (error) {
        const message = t("shared:itemLoadFailed", { item: t(`shared:object_${label}`) })
        return (
            <>
                <DialogTitle className="sr-only">{message}</DialogTitle>
                <p role="alert">{message}</p>
                {onRetry && <Button type="button" variant="outline" size="sm" className="self-start" onClick={onRetry}>{t("shared:retry")}</Button>}
            </>
        )
    }

    if (loading) {
        return (
            <>
                <DialogTitle className="sr-only">{t("shared:itemLoading", { item: t(`shared:object_${label}`) })}</DialogTitle>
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
