import { useTranslation } from "react-i18next"
import { useCallback, useRef } from 'react'
import { Navigate, Outlet } from 'react-router-dom'
import { Navbar } from './components/Navbar'
import { Toaster } from "@/components/ui/toast"
import { useUser } from '@/context/AuthContext'
import { ItemModalProvider } from "@/providers/ItemModalProvider"
import { Button } from "@/components/ui/button"
import { EventReminderManager } from "@/components/events/EventReminderManager"
import { Onboarding } from "@/onboarding/Onboarding"

const Layout = () => {
  const { t } = useTranslation()
  const { user, session, loading, accountDeleted, verificationFailed, refreshUser } = useUser()
  const logoutGuard = useRef(null)
  const registerLogoutGuard = useCallback(guard => {
    logoutGuard.current = guard
    return () => { if (logoutGuard.current === guard) logoutGuard.current = null }
  }, [])

  if (loading) return <div className="h-screen grid place-items-center w-screen">{t("shared:loadingWait")}</div>
  if (!user || !session) {
    if (verificationFailed) return (
      <div className="grid h-screen place-content-center gap-3 text-center">
        <p role="alert">{t("shared:sessionVerificationFailed")}</p>
        <Button type="button" onClick={refreshUser}>{t("shared:retry")}</Button>
      </div>
    )
    return <Navigate to="/login" replace state={{ accountDeleted }} />
  }

  return (
    <ItemModalProvider key={session.version}>
      <Onboarding session={session}>
        <div className="flex flex-col h-dvh gap-[var(--app-inset)] p-[var(--app-inset)] overflow-hidden [--app-inset:0.5rem]">
          <Navbar canLogout={() => logoutGuard.current?.() ?? true} />
          <main className="flex-1 min-h-0">
            <Outlet context={registerLogoutGuard} />
          </main>
          <Toaster />
          <EventReminderManager />
        </div>
      </Onboarding>
    </ItemModalProvider>
  )
}

export { Layout }
