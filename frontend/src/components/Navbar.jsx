import { useTranslation } from "react-i18next"
import { useContext } from "react"
import { AvatarWithBadge } from "@/components/ui/avatar-with-badge"
import { Info, Menu } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuGroup,
    DropdownMenuItem,
    DropdownMenuLabel,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Link } from "react-router-dom";
import { useUser } from "@/context/AuthContext"
import { useItemModal } from "@/context/ItemsModalContext"
import { Spinner } from "./ui/spinner";
import { ITEM_TYPES } from "@/lib/itemTypes"
import { toast } from "@/lib/toast"
import { AppearanceControls } from '@/components/AppearanceControls'
import { OnboardingContext } from "@/onboarding/OnboardingContext"

const createItems = [ITEM_TYPES.note, ITEM_TYPES.form, ITEM_TYPES.file, ITEM_TYPES.event]
    .filter(({ canCreate }) => canCreate)

function Navbar({ canLogout }) {
    const { t } = useTranslation()
    const openOnboarding = useContext(OnboardingContext)
    const { user, loading, session, logout } = useUser()
    const { openItem } = useItemModal()
    const openCreate = type => openItem(type, null, "create")

    async function handleLogout() {
        try {
            if (await canLogout?.() === false || session.signal.aborted) return
            await logout(session)
        } catch {
            if (!session.signal.aborted) toast.add({ title: t("shared:logoutFailed"), type: "error" })
        }
    }

    const user_username = user?.username ?? ""
    const info = (
        <Button type="button" variant="ghost" size="icon-sm" onClick={openOnboarding}
            aria-label={t("onboarding:open")} title={t("onboarding:open")}>
            <Info aria-hidden="true" />
        </Button>
    )
    

    return (

        <header className="flex justify-between items-center lg:grid lg:grid-cols-[1fr_auto_1fr] h-fit min-h-12.5 shrink-0  border-2 p-2 rounded-md bg-card ">
            {/* Left: logo */}
            <div className="min-w-0 shrink-0">
                <Button variant="ghost" size="sm" type="button">
                    <Link to="/">
                        <div className="flex flex-row font-bold text-lg">
                            <h2>Study</h2>
                            <h2 className="text-primary">Desk</h2>
                        </div>
                    </Link>
                </Button>
            </div>

            {/* Mobile menu (hidden on md+) */}
            <div className="flex min-w-0 flex-row gap-1.5 items-center sm:gap-2.5 lg:hidden">
                {!loading ? <p className="min-w-0 max-w-30 truncate">{t("shared:createdByUser", { name: user_username })}</p> : <Spinner />}
                <AppearanceControls />
                {info}
                <DropdownMenu>
                    <DropdownMenuTrigger render={<Button type="button" variant="default" size="sm" className="px-2" aria-label={t("shared:navigationMenu")}>
                        <Menu aria-hidden="true" />
                    </Button>} />
                    <DropdownMenuContent>
                        <DropdownMenuGroup>
                            <DropdownMenuLabel>{t("shared:create")}</DropdownMenuLabel>
                            {createItems.map(({ type }) => (
                                <DropdownMenuItem key={type} onClick={() => openCreate(type)}>{t(`shared:${type}`)}</DropdownMenuItem>
                            ))}
                        </DropdownMenuGroup>
                        <DropdownMenuSeparator />
                        <DropdownMenuGroup>
                            <DropdownMenuItem render={<Link to="/library" />}>
                                {t("shared:library")}
                            </DropdownMenuItem>
                            <DropdownMenuItem render={<Link to="/settings" />}>
                                {t("shared:settings")}
                            </DropdownMenuItem>
                            <DropdownMenuItem className="text-destructive" onClick={handleLogout}>
                                {t("shared:logout")}
                            </DropdownMenuItem>
                        </DropdownMenuGroup>
                    </DropdownMenuContent>
                </DropdownMenu>
            </div>

            {/* Desktop nav buttons (hidden on mobile) */}
            <div className="flex-row gap-2.5 items-center hidden lg:flex shrink-0 whitespace-nowrap">
                {createItems.map(({ type }) => (
                    <Button key={type} type="button" variant="ghost" size="lg" className="font-semibold"
                        onClick={() => openCreate(type)}>
                        {t(`shared:${type}`)}
                    </Button>
                ))}
                <Button variant="ghost" size="lg" className="font-semibold" render={<button type="button" ></button>}>
                    <Link to="/library">
                        {t("shared:library")}
                    </Link>
                </Button>
                <Button variant="ghost" size="lg" className="font-semibold" render={<button type="button"></button>}>
                    <Link to="/settings">
                        {t("shared:settings")}
                    </Link>
                </Button>
            </div>

            {/* Desktop right: username + avatar (hidden on mobile) */}
            <div className="hidden lg:flex min-w-0 flex-row gap-2.5 items-center justify-end">
                {!loading ? <p className="max-w-60 truncate">{t("shared:createdByUser", { name: user_username })}</p> : <Spinner />}
                <AppearanceControls />
                {info}
                <DropdownMenu>
                    <DropdownMenuTrigger render={<Button variant="ghost" size="icon" type="button" aria-label={t("shared:accountMenu")}><AvatarWithBadge username={user_username}></AvatarWithBadge></Button>} />
                    <DropdownMenuContent className="w-32">
                        <DropdownMenuGroup>
                            <DropdownMenuItem className="text-destructive" onClick={handleLogout}>
                                {t("shared:logout")}
                            </DropdownMenuItem>
                        </DropdownMenuGroup>
                    </DropdownMenuContent>
                </DropdownMenu>
            </div>

        </header>
    )
}

export { Navbar };
