import { LibraryRow } from "@/components/library/LibraryRow"

export function FormRow({ item, tags, selected, onToggle, compact }) {
    return <LibraryRow item={item} tags={tags} selected={selected} onToggle={onToggle} compact={compact} openLabel={`Open form ${item.title}`} />
}
