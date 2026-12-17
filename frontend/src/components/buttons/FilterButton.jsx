import { useTranslation } from "react-i18next"
import { Filter } from "lucide-react"
import { useRef, useState } from "react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { TagSelector } from "@/components/tags/TagSelector"
import { matchModes, sortOptions } from "@/lib/libraryFilterOptions"
import {
    DropdownMenu,
    DropdownMenuGroup,
    DropdownMenuTrigger,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuSub,
    DropdownMenuSubTrigger,
    DropdownMenuSubContent,
    DropdownMenuRadioGroup,
    DropdownMenuRadioItem,
    DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu"

export function FilterButton({
    size,
    itemsMode = true,
    selectedTags = [],
    match = "any",
    sort = "updated_at",
    order = "desc",
    onTagsChange,
    onMatchChange,
    onSortChange,
    onOrderChange,
    onReset,
    compact = false,
    disabled = false,
    tagOnly = false,
}) {
    const { t } = useTranslation()
    const [tagPickerOpen, setTagPickerOpen] = useState(false)
    const filterButton = useRef(null)

    return (
        <>
        <DropdownMenu>
            <DropdownMenuTrigger
                disabled={disabled}
                render={
                    <Button
                        variant="outline"
                        size={size}
                        className="px-2"
                        aria-label={t("library:filters")}
                        ref={filterButton}
                    >
                        <Filter />
                    </Button>
                }
            />

            <DropdownMenuContent>
                <DropdownMenuGroup>

                    <DropdownMenuItem disabled={!itemsMode || match === "none"} onClick={() => setTagPickerOpen(true)}>
                        {t("library:tagFilterCount", { count: selectedTags.length })}
                    </DropdownMenuItem>

                    {/* Tag matching */}
                    <DropdownMenuSub>
                        <DropdownMenuSubTrigger
                            disabled={!itemsMode}
                            className="data-disabled:opacity-50"
                        >
                            {t("library:filterMode")}
                        </DropdownMenuSubTrigger>

                        <DropdownMenuSubContent>
                            <DropdownMenuRadioGroup
                                value={match ?? ""}
                                onValueChange={value => onMatchChange(compact ? value || null : value)}
                            >
                                {(compact ? [{ label: "library:noTagRestriction", value: "" }, ...matchModes] : matchModes).map(mode => (
                                    <DropdownMenuRadioItem
                                        key={mode.value}
                                        value={mode.value}
                                        disabled={compact && !!mode.value && mode.value !== "none" && !selectedTags.length}
                                    >
                                        {t(mode.label)}
                                    </DropdownMenuRadioItem>
                                ))}
                            </DropdownMenuRadioGroup>
                        </DropdownMenuSubContent>
                    </DropdownMenuSub>

                    <DropdownMenuSeparator />

                    {!tagOnly && <>
                    {/* Sorting field */}
                    <DropdownMenuSub>
                        <DropdownMenuSubTrigger>
                            {t("library:sortBy")}
                        </DropdownMenuSubTrigger>

                        <DropdownMenuSubContent>
                            <DropdownMenuRadioGroup
                                value={sort}
                                onValueChange={onSortChange}
                            >
                                {(itemsMode ? [...sortOptions, { value: "tags", label: "shared:tags" }] : sortOptions).map(option => (
                                    <DropdownMenuRadioItem
                                        key={option.value}
                                        value={option.value}
                                    >
                                        {option.value === "title" && !itemsMode ? t("library:name") : t(option.label)}
                                    </DropdownMenuRadioItem>
                                ))}
                            </DropdownMenuRadioGroup>
                        </DropdownMenuSubContent>
                    </DropdownMenuSub>

                    {/* Sorting direction */}
                    <DropdownMenuSub>
                        <DropdownMenuSubTrigger>
                            {t("library:sortOrder")}
                        </DropdownMenuSubTrigger>

                        <DropdownMenuSubContent>
                            <DropdownMenuRadioGroup
                                value={order}
                                onValueChange={onOrderChange}
                            >
                                <DropdownMenuRadioItem value="asc">
                                    {t("library:ascending")}
                                </DropdownMenuRadioItem>

                                <DropdownMenuRadioItem value="desc">
                                    {t("library:descending")}
                                </DropdownMenuRadioItem>
                            </DropdownMenuRadioGroup>
                        </DropdownMenuSubContent>
                    </DropdownMenuSub>

                    <DropdownMenuSeparator />
                    </>}

                    <DropdownMenuItem
                        className="text-destructive"
                        onClick={onReset}
                    >
                        {t("library:resetFilters")}
                    </DropdownMenuItem>

                </DropdownMenuGroup>
            </DropdownMenuContent>
        </DropdownMenu>
        {tagPickerOpen && (
            <Dialog open onOpenChange={setTagPickerOpen}>
                <DialogContent className="max-h-[90dvh] overflow-y-auto" finalFocus={filterButton}>
                    <DialogTitle>{t("library:filterByTags")}</DialogTitle>
                    <DialogDescription>{compact ? t("library:previewTagFilter")
                        : t("library:libraryTagFilter")}</DialogDescription>
                    <TagSelector value={selectedTags} onChange={onTagsChange} allowCreate={false}
                        disabled={disabled} maxTags={compact ? 100 : undefined} />
                </DialogContent>
            </Dialog>
        )}
        </>
    )
}
