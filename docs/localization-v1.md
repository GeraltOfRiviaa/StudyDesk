# StudyDesk Localization V1

StudyDesk is adding English (`en`) and Czech (`cs`) interface text. The localization work covers language selection, translated validation and errors, feature interfaces, regional formatting, and language-independent search.

## Checkpoints

| Checkpoint | Status |
| --- | --- |
| CP1 — Foundation | Complete |
| CP2 — Error handling | Complete |
| CP3 — Shared UI and authentication | Complete |
| CP4 — Library, notes, tags and references | Complete |
| CP5 — Files | Complete |
| CP6 — Quizzes | Complete |
| CP7 — Events and calendar | Complete |
| CP8 — Dashboard | Complete |
| CP9 — Regional formatting | Complete |
| CP10 — Search | Complete |
| CP11 — Final verification | Automated verification complete, manual visual review pending |

## Language selection

1. `frontend/src/main.jsx` imports `frontend/src/i18n/index.js` before rendering the app. The i18next instance uses bundled JSON resources from `frontend/src/i18n/{en,cs}/`, with English as the fallback language and `shared` as the default namespace.
2. `readLanguage(browser)` in `frontend/src/i18n/language.js` checks the stored choice under `studydesk-language` and falls back to the browser's primary language. Regional variants such as `cs-CZ` use the base language. Unsupported languages use English.
3. `AppearanceControls` places the language menu beside the theme menu in the Navbar, Login, and Register. Selecting a language calls `i18n.changeLanguage(language)`. The same router and component instances stay mounted while translation subscribers rerender.
4. The `languageChanged` listener updates the HTML language attribute and saves the choice. If storage is unavailable, the selection still works for the current page. The app root hosts the existing theme provider so both signed-in and signed-out routes share the theme preference.

Resource keys describe meaning. Keep feature keys in the corresponding namespace, use named interpolation for values and pass `count` for plurals. React components subscribe through `useTranslation`. Keep user-created text in interpolation values or render it directly.

## Localized API errors

1. FastAPI registers the handlers in `backend/core/api_errors.py` from `backend/main.py`. An application error keeps its HTTP status, headers and English `detail`. It adds a stable `code` and optional numeric `params`. Existing structured details still carry recovery metadata.
2. Request validation returns a `detail` list. Each entry has a Pydantic `type`, field location `loc`, English `msg` and optional `ctx` with safe numeric limits. Custom validators use `PydanticCustomError`. The handler drops raw inputs and unexpected field names.
3. `frontend/src/api/client.js` throws the original failed response. `readApiError` in `frontend/src/api/errors.js` caches a parsed clone so callers can still inspect the response status, headers and recovery metadata. `formatApiError` translates codes and recognized field paths in the current locale. Unknown codes and network failures have localized fallbacks.

Event creation and editing call `eventErrorMessage(error, fallback, setError)` in `frontend/src/hooks/useEventWork.js`. For validation responses, it maps backend field names to fields in the Event editor and translates each mapped issue with `formatValidationIssue`. It returns the shared `formatApiError` result for the toast. Manual errors such as a date outside the recurrence rule resolve through the same error catalog.

## Shared controls and authentication

The Navbar, layout session status, dialog and toast controls, and account pages subscribe to locale changes with `useTranslation`. Zod auth schemas store translation keys. `FieldError` translates those keys at render time so errors already on screen update while form values stay mounted. Login and Register keep the error response and parsed data in local state and format it in the current locale. The shared item edit confirmation interpolates the item type with the case expected by the sentence.

## Library, notes, tags and references

The Library, item and tag pickers, note editor, and shared listing controls use the `library` catalog. `libraryFilterOptions.js` keeps URL and API values paired with message keys. The filter menu translates the key at render time. `BulkActionsButton` passes the selected count to plural-aware confirmation messages. The bulk API client continues to reconcile acknowledged targets by type and ID, and the feedback formatter uses the acknowledged counts.

## File upload and preview

The file creation and update modals use the `files` catalog for picker instructions, validation, upload feedback, metadata, preview and download controls. `uploadErrorToast` calls the common API error formatter. It retains the distinction between a rejected upload and a write that could have succeeded. Preview status maps to a translation key, while the original filename stays available for the image description and download.

## Quizzes, events and calendars

Quiz metadata, question editing, attempt controls and result history use the `forms` catalog. Question-type selectors translate stable option keys. Result feedback uses the existing score bands and resolves the chosen message at render time.

Event editing, recurrence, exclusions, reminders and calendar controls use the `events` catalog. Recurrence summaries and reminder timing use locale-aware plural forms. The calendar uses the locale supplied by the shared DayPicker wrapper and starts on Monday. Locale choices do not affect occurrence identities, fetch windows or how local start times are converted with Temporal.

## Dashboard views and editing

Dashboard controls use the `dashboard` catalog. The creation wizard translates item types through the shared catalog and view IDs in `dashboardSettings.js` at render time. The editor retains draft rectangle, filter, title and recovery state while toolbar and view labels update.

## Regional formatting

`frontend/src/i18n/regional.js` maps English to `en-US` and Czech to `cs-CZ`. The app uses that locale for displayed dates, percentages and file sizes. Clock displays use the 24-hour cycle. `EventDateInput` reads and writes form state through a React Hook Form controller. Complete dates are validated and converted to ISO date strings. Invalid or incomplete input is held as a text object, which the UI can redisplay but Event validation rejects. A locale change reformats a complete date and leaves unfinished text as entered. Calendar dates and occurrences still use the existing UTC and IANA timezone rules.

## Search

The Library, Dashboard listing and item pickers, tag searches, and reference picker share `substring_filter` in `backend/core/search_text.py`. It expands Unicode canonical accent variants and matches separately encoded combining marks. Query characters are escaped before use in MongoDB PCRE2. The original owner, visibility, sort, and cursor conditions still apply. The predicate scans candidate strings for a substring, so large owner-scoped searches remain bounded by the existing query and data limits. No stored search fields, indexes or migrations are required. [MongoDB regex and index behavior](https://www.mongodb.com/docs/manual/reference/operator/query/regex/#index-use)

## Verification

- The full backend suite passed all 269 tests in Linux Docker with a disposable MongoDB 8 instance. This includes error input redaction, authentication, and accent-insensitive search across Library and picker routes. A separate Windows run passed 226 tests and skipped 43 platform-specific file cases.
- The full frontend run with Chromium passed 155 of 158 tests. Focused reruns passed the three previously failing Dashboard and test-taking checks after correcting stale assertions and making the desktop viewport explicit before opening the account menu. The Event editor check passed again after connecting its errors to the shared translator. The separate navigation check that previously timed out passed in the full run.
- Targeted localization, regional formatting and API error checks passed all 12 tests after the Event fix. ESLint and the production build passed. Vite reported its existing chunk-size warning.
- The focused Chromium header check passed in English and Czech at 320px and 1280px in light and dark themes. It also checked that changing languages retains an unfinished login, Library filters, and row selection.

The Quiz terminology update passed 40 targeted frontend tests and eight Chromium scenarios covering the Dashboard wizard in both languages, Library sorting, navigation, shortcuts, editing, attempts, and results. ESLint and the production build passed. Vite reported its existing chunk-size warning.

### Manual visual review

- At mobile and desktop widths, switch between English and Czech in light and dark themes. Inspect the navigation, Library filters, tooltips, and dialogs for clipped or overlapping labels.
- Check Czech plurals in Library bulk confirmations and spacing in the Event date and recurrence pickers. Open File preview, Quiz results, and Dashboard editing controls in each locale.
- Open Dashboard **Add container** on mobile and desktop in both themes. Confirm that the item cards show Quiz in English and Kvíz in Czech.
