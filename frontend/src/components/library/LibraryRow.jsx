import { formatDate } from "@/i18n/regional"
import { useTranslation } from "react-i18next"
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { ListingTagBadges } from "./ListingTagBadges";
import { useItemModal } from "@/context/ItemsModalContext";
import { ITEM_TYPES } from "@/lib/itemTypes";

export function LibraryRow({ item, tags, selected, onToggle, openLabel, compact = false }) {
    const { t } = useTranslation()
    const { openItem } = useItemModal();
    const { type, id, title } = item;
    const itemType = ITEM_TYPES[type];
    const Icon = itemType?.Icon;
    const itemTags = tags.filter(tag => item.tags?.includes(tag.id));
    const rowTitle = <>
        {Icon && <Icon aria-hidden="true" className="size-4 shrink-0" />}
        <span className="truncate" title={compact ? title : undefined}>{title}</span>
    </>;

    return (
        <div role="row" data-tour="library-row" data-tour-item={item.id} className={compact
            ? "dashboard-table-columns grid min-h-8 items-center gap-1 border-b px-2"
            : "grid grid-cols-[minmax(0,1fr)_7rem] md:grid-cols-[minmax(0,1fr)_11rem_7rem] lg:grid-cols-[minmax(0,1fr)_14rem_8rem_8rem] items-center gap-2 px-2 min-h-9 border-b"}>
            <div role="cell" className="flex min-w-0 items-center gap-2">
                <Checkbox
                    aria-label={t("library:selectTitledItem", { type: t(`shared:selection_${type}`), title })}
                    checked={selected.has(`${type}:${id}`)}
                    onCheckedChange={() => onToggle(type, id)}
                />
                {itemType?.canOpen === false ? (
                    <span className="flex min-w-0 flex-1 items-center gap-2 px-2.5 text-sm">{rowTitle}</span>
                ) : (
                    <Button
                        type="button"
                        data-tour="library-open"
                        variant="ghost"
                        size="sm"
                        onClick={() => openItem(type, id)}
                        aria-label={openLabel}
                        className={compact ? "min-w-0 flex-1 truncate justify-start px-1 text-left"
                            : "min-w-0 flex-1 truncate text-left justify-start"}
                    >
                        {rowTitle}
                    </Button>
                )}
            </div>

            <div role="cell" className="min-w-0">
                <ListingTagBadges tags={itemTags} variant={compact ? "table" : "library"} />
            </div>

            {!compact && (
                <>
                    <span role="cell" className="hidden truncate text-sm text-muted-foreground md:block">{formatDate(item.created_at, { dateStyle: "short" })}</span>
                    <span role="cell" className="hidden truncate text-sm text-muted-foreground lg:block">{formatDate(item.updated_at, { dateStyle: "short" })}</span>
                </>
            )}
        </div>
    );
}
