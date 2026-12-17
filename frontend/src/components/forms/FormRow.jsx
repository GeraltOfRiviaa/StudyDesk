import { useTranslation } from "react-i18next"
import { LibraryRow } from "@/components/library/LibraryRow"

export function FormRow({ item, tags, selected, onToggle, compact }) {
    const { t } = useTranslation()
    return <LibraryRow item={item} tags={tags} selected={selected} onToggle={onToggle} compact={compact} openLabel={t("forms:openForm", { title: item.title })} />
}
