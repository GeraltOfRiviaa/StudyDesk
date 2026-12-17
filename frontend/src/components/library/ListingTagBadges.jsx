import { useTranslation } from "react-i18next"
import { Badge } from "@/components/ui/badge"
import { TagBadge } from "@/components/tags/TagBadge"

const libraryTagClasses = ["block", "hidden md:block", "hidden lg:block"]
const libraryOverflowClasses = ["md:hidden", "hidden md:flex lg:hidden", "hidden lg:flex"]

export function ListingTagBadges({ tags, variant = "library" }) {
    const { t } = useTranslation()
    const responsive = variant !== "library"
    return (
        <span className="flex min-w-0 items-center gap-1 overflow-hidden">
            {tags.slice(0, 3).map((tag, index) => (
                <span key={tag.id} title={tag.name}
                    data-table-tag={variant === "table" ? index + 1 : undefined}
                    data-catalog-tag={variant === "catalog" ? index + 1 : undefined}
                    className={`min-w-0 shrink ${responsive ? "" : libraryTagClasses[index]}`}>
                    <TagBadge tag={tag} />
                </span>
            ))}
            {[1, 2, 3].filter(count => tags.length > count).map(count => (
                <Badge key={count} variant="secondary"
                    data-table-overflow={variant === "table" ? count : undefined}
                    data-catalog-overflow={variant === "catalog" ? count : undefined}
                    aria-label={responsive ? t("library:moreTags", { count: tags.length - count }) : undefined}
                    className={`shrink-0 ${responsive ? "" : libraryOverflowClasses[count - 1]}`}>
                    +{tags.length - count}
                </Badge>
            ))}
        </span>
    )
}
