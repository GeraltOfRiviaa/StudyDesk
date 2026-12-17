import { useTranslation } from "react-i18next"
import { bulkUnlinkTags } from "@/api/bulkApi"
import { useBulkMutation } from "@/hooks/useBulkMutation"
import { bulkTagFeedback } from "@/lib/bulkFeedback"

export function useBulkUnlinkTags() {
    const { t } = useTranslation()
    return useBulkMutation({
        mutationFn: bulkUnlinkTags,
        feedback: result => bulkTagFeedback(result, "cleared"),
        errorTitle: t("library:bulkClearTagsFailed"),
        changesTags: true,
    })
}
