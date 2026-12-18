
import { Badge } from "@/components/ui/badge";
import { ImageIcon, Link2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useItemModal } from "@/context/ItemsModalContext";
import { ITEM_TYPES } from "@/lib/itemTypes";
import { isManualLink } from "@/api/linkApi";

export function LinkOrigin({ link }) {
    const { t } = useTranslation("library");
    const manual = isManualLink(link);
    const origin = link.automatic ? (manual ? "linkOriginBoth" : "linkOriginImage") : "linkOriginManual";
    const label = t(origin);
    return (
        <span className="inline-flex shrink-0 gap-0.5 [&>svg]:size-3" role="img" title={label} aria-label={label}>
            {manual && <Link2 aria-hidden="true" />}
            {link.automatic && <ImageIcon aria-hidden="true" />}
        </span>
    );
}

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
            <LinkOrigin link={link} />
            <span className="truncate">{link.title}</span>
        </Badge>
    );
}
