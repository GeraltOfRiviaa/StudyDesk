# StudyDesk Localization V1

StudyDesk is adding English (`en`) and Czech (`cs`) interface text. The localization work covers language selection, translated validation and errors, feature interfaces, regional formatting, and language-independent search.

## Checkpoints

| Checkpoint | Status |
| --- | --- |
| CP1 — Foundation | Complete |
| CP2 — Error handling | Complete |
| CP3 — Shared UI and authentication | Complete |
| CP4 — Library, notes, tags and references | Complete |
| CP5 — Files | Implemented, browser verification pending |
| CP6 — Forms | Implemented, browser verification pending |
| CP7 — Events and calendar | Implemented, regional input and browser checks pending |
| CP8 — Dashboard | Implemented, browser verification pending |
| CP9 — Regional formatting | Implemented, browser verification pending |
| CP10 — Search | Complete |
| CP11 — Final verification | In progress |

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

## Localized API errors

1. FastAPI registers the handlers in `backend/core/api_errors.py` from `backend/main.py`. An application error keeps its HTTP status, headers and English `detail`. It adds a stable `code` and optional numeric `params`. Existing structured details still carry recovery metadata.
2. Request validation returns a `detail` list. Each entry has a Pydantic `type`, field location `loc`, English `msg` and optional `ctx` with safe numeric limits. Custom validators use `PydanticCustomError`. The handler drops raw inputs and unexpected field names.
3. `frontend/src/api/client.js` throws the original failed response. `readApiError` in `frontend/src/api/errors.js` caches a parsed clone so callers can still inspect the response status, headers and recovery metadata. `formatApiError` translates codes and recognized field paths in the current locale. Unknown codes and network failures have localized fallbacks.

Targeted frontend verification covered 36 tests. The question-builder fixture had used an untyped validation message and now supplies a Pydantic error code and field path. The corrected file passed all five tests. ESLint passed. Backend error and authentication tests passed, including validation input redaction and rate-limit headers. The disposable MongoDB run passed the Forms API suite. The Event suite exposed two stale exact-response assertions, one repeated by method. After including the new codes in the expected payloads, the targeted Event cursor and ownership tests passed.

## Shared controls and authentication

The Navbar, layout session status, dialog and toast controls, and account pages subscribe to locale changes with `useTranslation`. Zod auth schemas store translation keys. `FieldError` translates those keys at render time so errors already on screen update while form values stay mounted. Login and Register keep the error response and parsed data in local state and format it in the current locale. The shared item edit confirmation interpolates the item type with the case expected by the sentence.

The seven localization and API error unit tests, ESLint, and production build passed. Chromium verified that a submitted Czech login form switches its displayed validation to English without losing the unfinished username.

## Library, notes, tags and references

The Library, item and tag pickers, note editor, and shared listing controls use the `library` catalog. `libraryFilterOptions.js` keeps URL and API values paired with message keys. The filter menu translates the key at render time. `BulkActionsButton` passes the selected count to plural-aware confirmation messages. The bulk API client continues to reconcile acknowledged targets by type and ID, and the feedback formatter uses the acknowledged counts.

The 22 targeted localization, Library pagination, frontend reliability, and bulk API checks passed. Chromium also passed the Library sorting and filter regression. Browser fixtures set their test locale before app startup so English assertions are independent of the host locale. The Czech-to-English auth test and English error layout regression passed in the same run.

## File upload and preview

The file creation and update modals use the `files` catalog for picker instructions, validation, upload feedback, metadata, preview and download controls. `uploadErrorToast` calls the common API error formatter. It retains the distinction between a rejected upload and a write that could have succeeded. Preview status maps to a translation key, while the original filename stays available for the image description and download.

The 21 targeted file API, file management and localization tests passed, including disabled duplicate submission, unchanged download names, and partial link saves. ESLint passed. Locale-specific regional formatting is tracked in CP9.

## Forms, events and calendars

Form metadata, question editing, attempt controls and result history use the `forms` catalog. Question-type selectors translate stable option keys. Result feedback uses the existing score bands and resolves the chosen message at render time. The 21 Forms localization, question-builder, attempt, and result tests passed.

Event editing, recurrence, exclusions, reminders and calendar controls use the `events` catalog. Recurrence summaries and reminder timing use locale-aware plural forms. The calendar uses the locale supplied by the shared DayPicker wrapper and starts on Monday. Locale choices do not affect occurrence identities, fetch windows or how local start times are converted with Temporal. The 31 targeted locale, event field, reminder and Dashboard calendar tests passed. Editable date formats and remaining browser verification are tracked below.

## Dashboard views and editing

Dashboard controls use the `dashboard` catalog. The creation wizard translates the view IDs in `dashboardSettings.js` at render time. The editor retains draft rectangle, filter, title and recovery state while toolbar and view labels update. The 22 targeted Dashboard geometry, settings, listing and localization checks passed. Browser verification remains pending.

## Regional formatting

`frontend/src/i18n/regional.js` maps English to `en-US` and Czech to `cs-CZ`. The app uses that locale for displayed dates, percentages and file sizes. Clock displays use the 24-hour cycle. `EventDateInput` reads and writes form state through a React Hook Form controller. Complete dates are validated and converted to ISO date strings. Invalid or incomplete input is held as a text object, which the UI can redisplay but Event validation rejects. A locale change reformats a complete date and leaves unfinished text as entered. Calendar dates and occurrences still use the existing UTC and IANA timezone rules.

The 37 targeted checks passed, including leap days, invalid dates, live formatting of a saved date after changing locale, and the Prague DST boundary. The production build passed with a Vite chunk-size warning. The date editor and month layout browser checks need a verified rerun.

## Search

The Library, Dashboard listing and item pickers, tag searches, and reference picker share `substring_filter` in `backend/core/search_text.py`. It expands Unicode canonical accent variants and matches separately encoded combining marks. Query characters are escaped before use in MongoDB PCRE2. The original owner, visibility, sort, and cursor conditions still apply. The predicate scans candidate strings for a substring, so large owner-scoped searches remain bounded by the existing query and data limits. No stored search fields, indexes or migrations are required. [MongoDB regex and index behavior](https://www.mongodb.com/docs/manual/reference/operator/query/regex/#index-use)

The disposable MongoDB integration check passed for composed and decomposed titles, case and accents in the query, literal brackets, mixed-item cursor pagination, a tag lookup and reference picker ownership.
