import i18next from "i18next"
import { initReactI18next } from "react-i18next"
import enShared from "./en/shared.json" with { type: "json" }
import csShared from "./cs/shared.json" with { type: "json" }
import enErrors from "./en/errors.json" with { type: "json" }
import csErrors from "./cs/errors.json" with { type: "json" }
import { applyLanguage, fallbackLanguage, readLanguage, supportedLanguages } from "./language.js"

const browser = typeof window === "undefined" ? undefined : window
const language = readLanguage(browser)
const i18n = i18next.createInstance()

// Bundle the resources so a language change needs no fetch or loading screen.
i18n.use(initReactI18next).init({
    lng: language,
    fallbackLng: fallbackLanguage,
    supportedLngs: supportedLanguages,
    resources: {
        en: { shared: enShared, errors: enErrors },
        cs: { shared: csShared, errors: csErrors },
    },
    defaultNS: "shared",
    initAsync: false,
    interpolation: { escapeValue: false },
    react: { useSuspense: false },
})

if (browser) {
    browser.document.documentElement.lang = language
    i18n.on("languageChanged", nextLanguage => applyLanguage(browser, nextLanguage))
}

export default i18n
