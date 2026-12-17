import { useTranslation } from "react-i18next"
import { formatResultScore } from "@/lib/formResults"
import { formatTestTime } from "@/lib/formTest"

export function FormView({ form, history }) {
    const { t } = useTranslation()
    const { statistics, complete } = history
    return (
        <>
            {form.description?.trim() && <p className="whitespace-pre-wrap wrap-anywhere">{form.description}</p>}
            {complete && !statistics && <p className="text-sm text-muted-foreground">{t("forms:notTaken")}</p>}
            <dl className="grid grid-cols-2 gap-3 text-sm">
                {statistics && <>
                    <div><dt className="text-muted-foreground">{t("forms:averageScore")}</dt><dd>{formatResultScore(statistics.average)}</dd></div>
                    <div><dt className="text-muted-foreground">{t("forms:latestScore")}</dt><dd>{formatResultScore(statistics.progression.at(-1).score)}</dd></div>
                </>}
                <div><dt className="text-muted-foreground">{t("forms:questionCount")}</dt><dd>{form.questions?.length ?? 0}</dd></div>
                {form.time_to_finish != null && (
                    <div><dt className="text-muted-foreground">{t("forms:timeLimit")}</dt><dd>{formatTestTime(form.time_to_finish)}</dd></div>
                )}
            </dl>
        </>
    )
}
