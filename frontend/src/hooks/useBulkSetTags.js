import { useTranslation } from "react-i18next"
import { bulkSetTags } from "@/api/bulkApi"
import { useBulkMutation } from "@/hooks/useBulkMutation"
import { bulkTagFeedback } from "@/lib/bulkFeedback"

export function useBulkSetTags() {
    const { t } = useTranslation()
    return useBulkMutation({
        mutationFn: bulkSetTags,
        feedback: result => bulkTagFeedback(result, "added"),
        errorTitle: t("library:bulkApplyTagsFailed"),
        changesTags: true,
    })
}
