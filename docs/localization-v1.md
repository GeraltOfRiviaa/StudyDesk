# StudyDesk Localization V1

StudyDesk is adding English (`en`) and Czech (`cs`) interface text. The localization work covers language selection, translated validation and errors, feature interfaces, regional formatting, and language-independent search.

## Checkpoints

| Checkpoint | Status |
| --- | --- |
| CP1 — Foundation | Complete |
| CP2 — Error handling | In progress |
| CP3 — Shared UI and authentication | Pending |
| CP4 — Library, notes, tags and references | Pending |
| CP5 — Files | Pending |
| CP6 — Forms | Pending |
| CP7 — Events and calendar | Pending |
| CP8 — Dashboard | Pending |
| CP9 — Regional formatting | Pending |
| CP10 — Search | Pending |
| CP11 — Final verification | Pending |

## Language selection

1. `frontend/src/main.jsx` imports `frontend/src/i18n/index.js` before rendering the app. The i18next instance uses bundled JSON resources from `frontend/src/i18n/{en,cs}/`, with English as the fallback language and `shared` as the default namespace.
2. `readLanguage(browser)` in `frontend/src/i18n/language.js` checks the stored choice under `studydesk-language` and falls back to the browser's primary language. Regional variants such as `cs-CZ` use the base language. Unsupported languages use English.
3. `AppearanceControls` places the language menu beside the theme menu in the Navbar, Login, and Register. Selecting a language calls `i18n.changeLanguage(language)`. The same router and component instances stay mounted while translation subscribers rerender.
4. The `languageChanged` listener updates the HTML language attribute and saves the choice. If storage is unavailable, the selection still works for the current page. The app root hosts the existing theme provider so both signed-in and signed-out routes share the theme preference.

Resource keys describe meaning. Keep feature keys in the corresponding namespace, use named interpolation for values and pass `count` for plurals. React components subscribe through `useTranslation`. Keep user-created text in interpolation values or render it directly.

### Foundation verification

- `node --test tests/localization.test.js` passed four tests for key parity, detection, persistence, runtime language changes and fallback. Targeted ESLint and the production build passed. Vite reported its chunk-size warning.
- The focused Chromium language test passed with a disposable profile. It simulated a Czech browser, switched to English on a mobile viewport while preserving an unfinished login field, checked persistence after reload and switched back on Register.
- The existing authentication error placement browser test passed. The separate navigation browser check timed out at its existing 45-second limit and remains to be verified.
