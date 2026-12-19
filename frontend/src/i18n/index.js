import i18next from "i18next"
import { initReactI18next } from "react-i18next"
import enShared from "./en/shared.json" with { type: "json" }
import csShared from "./cs/shared.json" with { type: "json" }
import enErrors from "./en/errors.json" with { type: "json" }
import csErrors from "./cs/errors.json" with { type: "json" }
import { applyLanguage, fallbackLanguage, readLanguage, supportedLanguages } from "./language.js"

import enAuth from "./en/auth.json" with { type: "json" }
import csAuth from "./cs/auth.json" with { type: "json" }

import enLibrary from "./en/library.json" with { type: "json" }
import csLibrary from "./cs/library.json" with { type: "json" }

import enFiles from "./en/files.json" with { type: "json" }
import csFiles from "./cs/files.json" with { type: "json" }

import enForms from "./en/forms.json" with { type: "json" }
import csForms from "./cs/forms.json" with { type: "json" }

import enEvents from "./en/events.json" with { type: "json" }
import csEvents from "./cs/events.json" with { type: "json" }

import enDashboard from "./en/dashboard.json" with { type: "json" }
import csDashboard from "./cs/dashboard.json" with { type: "json" }
import enOnboarding from "./en/onboarding.json" with { type: "json" }
import csOnboarding from "./cs/onboarding.json" with { type: "json" }

const browser = typeof window === "undefined" ? undefined : window
const language = readLanguage(browser)
const i18n = i18next.createInstance()

// Bundle the resources so a language change needs no fetch or loading screen.
i18n.use(initReactI18next).init({
    lng: language,
    fallbackLng: fallbackLanguage,
    supportedLngs: supportedLanguages,
    resources: {
        en: { shared: enShared, errors: enErrors, auth: enAuth, library: enLibrary, files: enFiles, forms: enForms, events: enEvents, dashboard: enDashboard, onboarding: enOnboarding },
        cs: { shared: csShared, errors: csErrors, auth: csAuth, library: csLibrary, files: csFiles, forms: csForms, events: csEvents, dashboard: csDashboard, onboarding: csOnboarding },
    },
    defaultNS: "shared",
    initAsync: false,
    interpolation: { escapeValue: false },
    react: { useSuspense: false },
})

if (browser) {
    browser.document.documentElement.lang = language
    i18n.on("languageChanged", () => applyLanguage(browser, i18n.resolvedLanguage ?? fallbackLanguage))
}

export default i18n
