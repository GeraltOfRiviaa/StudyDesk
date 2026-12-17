import { useTranslation } from "react-i18next"
import { Button } from "@/components/ui/button"

export function FormHistoryStatus({ history, onReload = history.reload, disabled, showLoading = true }) {
    const { t } = useTranslation()
    if (history.badCursor) return (
        <div className="space-y-2">
            <p role="alert">{t("forms:historyChanged")}</p>
            <Button type="button" variant="outline" disabled={disabled} onClick={onReload}>{t("forms:reloadHistory")}</Button>
        </div>
    )
    if (history.error) {
        const unavailable = history.error instanceof Response && history.error.status === 404
        return (
            <div className="space-y-2">
                <p role="alert">{unavailable ? t("forms:formUnavailable")
                    : history.items.length ? t("forms:loadOlderFailed") : t("forms:loadHistoryFailed")}</p>
                {!unavailable && <Button type="button" variant="outline" disabled={disabled} onClick={history.retry}>{t("forms:retryHistory")}</Button>}
            </div>
        )
    }
    if (showLoading && !history.complete) return (
        <p role="status" className="text-sm text-muted-foreground">
            {history.fetchStatus === "paused" ? t("forms:waitingConnection")
                : history.items.length ? t("forms:loadingStatistics") : t("forms:loadingHistory")}
        </p>
    )
    return null
}
