
import { Badge } from "@/components/ui/badge";
import { Link2 } from "lucide-react";
import { useItemModal } from "@/context/ItemsModalContext";
import { ITEM_TYPES } from "@/lib/itemTypes";

export function LinkBadge({ link }) {
    const { openItem } = useItemModal();
    const canOpen = ITEM_TYPES[link.item_type]?.canOpen !== false;

    return (
        <Badge
            variant="outline"
            className={canOpen ? "gap-1 cursor-pointer rounded-md hover:bg-accent" : "gap-1"}
            render={
                canOpen ? <button
                    type="button"
                    onClick={() => openItem(link.item_type, link.item_id)}
                /> : undefined
            }
        >
            <Link2 className="size-3" />
            <span className="truncate">{link.title}</span>
        </Badge>
    );
}
