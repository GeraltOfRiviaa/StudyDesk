import { useTranslation } from "react-i18next"

import { useEffect, useState } from "react";
import { api } from "@/api/client";
import { isManualLink } from "@/api/linkApi";
import { LinkOrigin } from "./LinkTagBadge";
import { X, Link2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import {
    Command,
    CommandEmpty,
    CommandGroup,
    CommandItem,
    CommandList,
    CommandInput,
} from "@/components/ui/command";
import { useItemModal } from "@/context/ItemsModalContext";
import { ITEM_TYPES } from "@/lib/itemTypes";
import { Button } from "../ui/button";


export function LinkSelector({
    value = [],
    onChange,
    sourceType = null,
    sourceId = null,
    disabled = false,
}) {
    const { t } = useTranslation()
    const [query, setQuery] = useState("");
    const [result, setResult] = useState(null);
    const { activeItem, openItem } = useItemModal();
    const modalSignal = activeItem.signal;
    const term = query.trim();
    const items = result?.term === term ? result.items : [];
    const loading = !!term && result?.term !== term;

    // Search matching items in the database
    useEffect(() => {
        if (!term || disabled) return;
        const controller = new AbortController();
        const signal = AbortSignal.any([controller.signal, modalSignal]);

        // Debounce requests while typing
        const timeout = setTimeout(async () => {
            if (signal.aborted) return;
            try {
                const params = new URLSearchParams({
                    q: term,
                    limit: "20",
                });

                if (sourceType && sourceId) {
                    params.set("source_type", sourceType);
                    params.set("source_id", sourceId);
                }

                const results = await api(
                    `/links/items?${params.toString()}`, { signal }
                );

                if (!signal.aborted) setResult({ term, items: results });
            } catch (error) {
                if (!signal.aborted) {
                    console.error("Could not search items", error);
                    setResult({ term, items: [] });
                }
            }
        }, 300);

        return () => {
            controller.abort();
            clearTimeout(timeout);
        };
    }, [term, sourceType, sourceId, modalSignal, disabled]);


    // Exclude items already selected
    const suggestions = items.filter(item =>
        !value.some(link =>
            isManualLink(link) &&
            link.item_id === item.id &&
            link.item_type === item.type
        )
    );


    function selectLink(item) {
        if (disabled || modalSignal.aborted) return;
        const existing = value.find(link => link.item_id === item.id && link.item_type === item.type);

        if (existing && !isManualLink(existing)) {
            onChange(value.map(link => link === existing ? { ...link, manual: true } : link));
        } else if (!existing) {
            onChange([
                ...value,
                {
                    item_id: item.id,
                    item_type: item.type,
                    title: item.title,
                },
            ]);
        }

        setQuery("");
        setResult(null);
    }


    function removeLink(link) {
        if (disabled || modalSignal.aborted) return;
        // Keep the automatic origin visible after deselecting a manual reference.
        onChange(link.automatic
            ? value.map(item => item === link ? { ...item, manual: false } : item)
            : value.filter(item => item !== link));
    }


    return (
        <div className="flex flex-col gap-2">

            <Command shouldFilter={false}>
                <CommandInput
                    value={query}
                    onValueChange={setQuery}
                    placeholder={t("library:searchLinkItems")}
                    disabled={disabled}
                />

                {!disabled && query.trim() && (
                    <CommandList>
                        <CommandGroup className="border my-2 rounded-md">
                            {suggestions.map(item => (
                                <CommandItem
                                    key={`${item.type}-${item.id}`}
                                    value={`${item.type}-${item.id}`}
                                    onSelect={() => selectLink(item)}
                                    className="mb-1 last:mb-0 cursor-pointer rounded-sm! px-3 py-2 bg-transparent! hover:bg-accent!"
                                >
                                    <Link2 className="size-4 mr-2" />

                                    <span className="flex-1 truncate">
                                        {item.title}
                                    </span>

                                    <Badge variant="secondary" title={t(`shared:${item.type}`)}>
                                        {item.type}
                                    </Badge>
                                </CommandItem>
                            ))}
                        </CommandGroup>

                        {suggestions.length === 0 && (
                            <CommandEmpty>
                                {loading
                                    ? t("library:searching")
                                    : t("library:noMatchingItems")}
                            </CommandEmpty>
                        )}
                    </CommandList>
                )}
            </Command>


            <div className="flex flex-wrap gap-2 pt-2">
                {value.map(link => (
                    <div
                        key={`${link.item_type}-${link.item_id}`}
                        className="flex min-w-0 max-w-full items-center gap-1"
                    >
                        {/* Let long titles shrink so the item type and remove button stay visible. */}
                        <Badge
                            variant="outline"
                            className="min-w-0 shrink! gap-2"
                        >
                            <LinkOrigin link={link} />
                            {ITEM_TYPES[link.item_type]?.canOpen === false ? (
                                <span className="truncate">{link.title}</span>
                            ) : (
                                <Button
                                    type="button"
                                    onClick={() => openItem(link.item_type, link.item_id)}
                                    variant="ghost"
                                    disabled={disabled}
                                    className="min-w-0 shrink!"
                                >
                                    <span className="min-w-0 truncate">{link.title}</span>
                                </Button>
                            )}

                            <span className="shrink-0 text-muted-foreground" title={t(`shared:${link.item_type}`)}>
                                {link.item_type}
                            </span>
                        </Badge>

                        {isManualLink(link) && <button
                            type="button"
                            className="shrink-0 rounded-md"
                            onClick={() => removeLink(link)}
                            aria-label={t(link.automatic ? "library:removeManualReference" : "library:removeNamed", { name: link.title })}
                            disabled={disabled}
                        >
                            <X className="size-3" />
                        </button>}
                    </div>
                ))}
            </div>
        </div>
    );
}
