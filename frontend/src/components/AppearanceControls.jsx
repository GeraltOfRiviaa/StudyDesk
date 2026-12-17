import { Languages } from "lucide-react"
import { useTranslation } from "react-i18next"
import { Button } from "@/components/ui/button"
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuRadioGroup,
    DropdownMenuRadioItem,
    DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { ModeToggle } from "./ThemeToggle"

function LanguageToggle() {
    const { t, i18n } = useTranslation()

    return (
        <DropdownMenu>
            <DropdownMenuTrigger render={
                <Button variant="outline" size="icon" type="button" aria-label={t("language")}>
                    <Languages aria-hidden="true" />
                </Button>
            } />
            <DropdownMenuContent align="end">
                <DropdownMenuRadioGroup value={i18n.resolvedLanguage} onValueChange={language => i18n.changeLanguage(language)}>
                    <DropdownMenuRadioItem value="en" lang="en">English</DropdownMenuRadioItem>
                    <DropdownMenuRadioItem value="cs" lang="cs">Čeština</DropdownMenuRadioItem>
                </DropdownMenuRadioGroup>
            </DropdownMenuContent>
        </DropdownMenu>
    )
}

export function AppearanceControls() {
    const { t } = useTranslation()
    return (
        <div role="group" aria-label={t("appearance")} className="flex shrink-0 items-center gap-1">
            <ModeToggle />
            <LanguageToggle />
        </div>
    )
}
