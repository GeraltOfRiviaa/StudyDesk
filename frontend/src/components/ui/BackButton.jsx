import { ArrowLeft } from "lucide-react"
import { Link, useLocation } from "react-router-dom"
import { Button } from "@/components/ui/button"
import { backDestination } from "@/lib/backNavigation"

export function BackButton({ fallback = "/library" }) {
    const { to, state } = backDestination(useLocation(), fallback)
    return (
        <Button variant="outline" nativeButton={false} render={<Link to={to} state={state} replace />}>
            <ArrowLeft aria-hidden="true" />
            Back
        </Button>
    )
}
