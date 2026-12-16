export const supportedLanguages = ["en", "cs"]
export const fallbackLanguage = "en"
export const languageStorageKey = "studydesk-language"

export function detectLanguage(preference, browserLanguage) {
    if (supportedLanguages.includes(preference)) return preference
    const baseLanguage = browserLanguage?.toLowerCase().split("-")[0]
    return supportedLanguages.includes(baseLanguage) ? baseLanguage : fallbackLanguage
}

export function readLanguage(browser) {
    let preference
    try {
        preference = browser?.localStorage.getItem(languageStorageKey)
    } catch {
        // Storage can be disabled. The browser language still works.
    }
    return detectLanguage(preference, browser?.navigator.language)
}

export function applyLanguage(browser, language) {
    if (!browser) return
    browser.document.documentElement.lang = language
    try {
        browser.localStorage.setItem(languageStorageKey, language)
    } catch {
        // A storage failure only affects persistence on reload.
    }
}
