import { useTranslation } from "react-i18next"

export function GiftIssues({ skipped, omissions }) {
    const { t } = useTranslation()
    const location = entry => entry.line !== undefined
        ? t("forms:gift.line", { line: entry.line }) : t("forms:gift.questionPosition", { position: entry.position })
    return <>
        {skipped.length > 0 && <div>
            <h3 className="font-medium">{t("forms:gift.skipped", { count: skipped.length })}</h3>
            <ul className="list-disc space-y-1 pl-5">
                {skipped.map(entry => <li className="wrap-anywhere" key={entry.line ?? entry.position}>
                    <strong>{location(entry)}</strong> {entry.title} — {t(`forms:gift.reason.${entry.reason}`)}
                    {entry.message && ` ${entry.message}`}
                </li>)}
            </ul>
        </div>}
        {omissions.length > 0 && <div>
            <h3 className="font-medium">{t("forms:gift.omissions")}</h3>
            <ul className="list-disc space-y-1 pl-5">
                {omissions.map(entry => <li key={entry.line ?? entry.position}>
                    <strong>{location(entry)}</strong> {entry.fields.map(field => t(`forms:gift.field.${field}`)).join(", ")}
                </li>)}
            </ul>
        </div>}
    </>
}
