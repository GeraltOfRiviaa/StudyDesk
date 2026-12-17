//ThemeToggle.jsx
import { useTranslation } from "react-i18next"
import { Moon, Sun } from "lucide-react"
import { Button } from "@/components/ui/button"
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { useTheme } from "@/context/ThemeContext"

export function ModeToggle() {
    const { t } = useTranslation()
    const { setTheme } = useTheme()

    return (
        <DropdownMenu>
            {/*Base UI uses render, not asChild*/}
            <DropdownMenuTrigger
                render={
                    <Button variant="outline" size="icon" type="button" aria-label={t("theme")}>
                        <Sun className="h-[1.2rem] w-[1.2rem] scale-100 rotate-0 transition-all dark:scale-0 dark:-rotate-90" />
                        <Moon className="absolute h-[1.2rem] w-[1.2rem] scale-0 rotate-90 transition-all dark:scale-100 dark:rotate-0" />
                        <span className="sr-only">{t("theme")}</span>
                    </Button>
                }
            />
            <DropdownMenuContent align="end">
                <DropdownMenuItem onClick={() => setTheme("light")}>{t("light")}</DropdownMenuItem>
                <DropdownMenuItem onClick={() => setTheme("dark")}>{t("dark")}</DropdownMenuItem>
                <DropdownMenuItem onClick={() => setTheme("system")}>{t("system")}</DropdownMenuItem>
            </DropdownMenuContent>
        </DropdownMenu>
    )
}