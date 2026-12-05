import { LibraryRow } from "@/components/library/LibraryRow"

export function FormRow({ item, tags, selected, onToggle }) {
    return <LibraryRow item={item} tags={tags} selected={selected} onToggle={onToggle} openLabel={`Open form ${item.title}`} />
}
