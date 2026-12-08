import { useQuery } from "@tanstack/react-query"
import { fetchContainers } from "@/api/containersApi"
import { useUser } from "@/context/AuthContext"
import { InvalidDashboardLayout } from "@/lib/dashboardLayout"

export const containersKey = session => ["containers", session?.userId, session?.version]

export function useContainers() {
    const { session } = useUser()

    return useQuery({
        // A new sign-in gets a fresh cache entry even for the same account.
        queryKey: containersKey(session),
        enabled: !!session && !session.signal.aborted,
        // Deletions elsewhere can detach saved item and tag references.
        refetchOnMount: "always",
        queryFn: ({ signal }) => {
            session.signal.throwIfAborted()
            return fetchContainers({ signal: AbortSignal.any([signal, session.signal]) })
        },
        retry: (count, error) => count < 1 && !(error instanceof InvalidDashboardLayout) &&
            !(error instanceof Response && error.status === 401),
    })
}
