import { useTranslation } from "react-i18next"
import { bulkRemoveLinks } from "@/api/bulkApi"
import { useBulkMutation } from "@/hooks/useBulkMutation"
import { bulkLinkFeedback } from "@/lib/bulkFeedback"

export function useBulkRemoveLinks() {
    const { t } = useTranslation()
    return useBulkMutation({
        mutationFn: bulkRemoveLinks,
        feedback: bulkLinkFeedback,
        errorTitle: t("library:bulkRemoveLinksFailed"),
    })
}
