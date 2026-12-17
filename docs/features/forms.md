# Quizzes

Quizzes are private study items with an authored question set and a history of completed attempts. Create them from the Library and take timed or untimed quizzes.

## Using quizzes

Create a quiz from the Library's add-item menu. The quiz modal opens in View with the description, question count, optional time limit, latest completed score, and average across all completed attempts. The scores appear after all history pages load. An empty history shows **Not taken yet**. Turn off **View** to edit metadata, tags, links, or the time limit.

Use **Edit questions**, **Take quiz**, or **View results** from the footer in either mode. The builder displays questions in authored order and enables **Take quiz** once a nonempty question list is saved and there are no pending edits or unresolved writes. Quiz pages use an in-app **Back** button that restores the originating route and its Library filters, when present.

The quiz page displays one shuffled question at a time and keeps unfinished selections in memory. The header **Submit** accepts unanswered questions after confirmation. The last question also offers **Submit** once an answer is selected. Leaving an active quiz prompts the user before discarding the attempt.

Results show points, percentage, completion time, and question detail when available. The detail uses green for selected correct answers, red for selected incorrect answers, and yellow with a **!** for missed correct answers. Unselected incorrect answers use default styling. History loads all pages before calculating attempt count, average, best score, and score progression. To reset results, use **Reset results** in the quiz modal's Edit mode. Confirming the reset also invalidates unfinished attempts.

The interface uses Quiz in English and Kvíz in Czech. The item type is `form`, and the collection and API paths continue to use `forms`.

## Data flow

1. The item modal uses `useFormManagement()` to read or edit metadata through `formsApi.js`. The backend form router scopes the request to the account, reads or updates the `forms` document, and returns metadata with the question version. The modal loads typed links separately and saves them after a confirmed metadata write. [Form management hook](../../frontend/src/hooks/useFormManagement.js) · [Forms API client](../../frontend/src/api/formsApi.js) · [Forms router](../../backend/routers/forms.py)
2. The question builder submits its full draft through `useQuestionSave()`. The server checks the expected version and whether confirmation is required, then advances the appropriate revisions and cleans up older records. The builder refreshes the form data after a confirmed save. [Question builder](../../frontend/src/pages/QuestionBuilder.jsx) · [Question save hook](../../frontend/src/hooks/useQuestionSave.js) · [Revision cleanup](../../backend/core/form_maintenance.py)
3. The test page uses `useTestAttempt()` to start and submit. `start_form_attempt()` stores the owned temporary attempt and returns shuffled questions with stable IDs. `submit_form_attempt()` checks the current revision, scores selections on the server, and stores the result in `form_responses` before clearing the temporary attempt. [Test hook](../../frontend/src/hooks/useTestAttempt.js) · [Attempt service](../../backend/core/form_attempts.py) · [Response service](../../backend/core/form_responses.py)
4. `FormResults` and the form modal use `useFormResultHistory()` to page through current results. Reset sends the confirmed revision and refreshes the affected history and detail queries. On a conflict or uncertain write, the revision and retry rules below guide recovery. [Result hooks](../../frontend/src/hooks/useFormResults.js) · [Response router](../../backend/routers/form_responses.py)

## API

Quizzes appear in `/library` by default and can be selected with `collections=forms`. They also participate in Tags, Links, and bulk actions. Forms routes use the session cookie and the same browser write protection as Notes. See the API reference for request bodies, response fields, and error statuses. [Generated API reference](http://localhost:8000/docs#/Forms)

| Endpoint | Behavior |
| --- | --- |
| `POST /forms/` | Create an empty form at question version `1`. Send a title and optional description, tags, and time limit. Omit `questions` or send `[]`. Returns `201` with `inserted_id`. |
| `GET /forms/` | List lightweight rows with the same filters, sorting, and cursor headers as Notes. The default page size is 50 and the maximum is 100. |
| `GET /forms/{form_id}` | Get the owned form, including its stored questions and question version. |
| `PATCH /forms/{form_id}` | Update metadata and preserve existing questions, the question version, and responses. Omitted fields keep their values. Use `null` to clear the description or time limit and `[]` to clear tags. |
| `DELETE /forms/{form_id}` | Remove the owned form and its links, attempts, and responses. Returns `{"deleted": 1}`. |

Individual routes return `404` for missing or foreign-owned forms. Individual, bulk, and account deletion return `409` before cleanup if a response for an owned form has an inconsistent owner. A cleanup interruption can return `503` after some dependent data has been removed. Retry the deletion to finish.

If a metadata update returns `503`, reload the form before retrying. MongoDB may have applied the update before the API lost its acknowledgment.

### Starting a test

Send an authenticated `POST /forms/{form_id}/attempts` without a request body. An owned, nonempty form returns `201` with `attempt_id`, `form_id`, `title`, `description`, `questions_version`, `started_at`, `deadline`, `expires_at`, and the shuffled `questions`. Question and option IDs stay stable. The attempt includes only question IDs, titles, input types, and options with their IDs, answer text, and optional descriptions.

- Timed attempts return a `deadline` for the client countdown and an `expires_at` 10 seconds later for submission. The test page submits automatically when the countdown ends.
- Untimed attempts return `deadline: null` and expire 24 hours after starting. Metadata edits leave the stored times for existing attempts intact.
- Starting an empty form returns `409`. Missing or foreign-owned forms return `404`. An unconfirmed attempt write returns `503`. A retry starts a new attempt, and any earlier unconfirmed write ages out.
- Attempts are temporary. MongoDB removes expired attempts, and form or account deletion removes the associated owned attempts.

### Submitting a test and reading results

| Endpoint | Behavior |
| --- | --- |
| `POST /forms/{form_id}/attempts/{attempt_id}/submit` | Send `{"answers": [{"question_id": 1, "option_ids": [2]}]}` or `{"answers": []}`. Returns `201` with the scored result, or `200` with the saved outcome on a matching retry. |
| `GET /forms/{form_id}/responses` | Returns the owner's completed attempts in `items`, plus `next_cursor`, `has_more`, and `results_revision`. Results are newest first. The default `limit` is 30 and the maximum is 100. |
| `GET /forms/{form_id}/responses/{response_id}` | Returns the owner's completed result by its ID, which is the original attempt ID. |

The server validates selections and computes `earned_points`, `max_points`, `score` as a percentage rounded to two decimal places, and `finish_time` in elapsed seconds. A correct single-choice or true/false answer earns one point. Multiple choice earns one point per correct selection and loses one point per incorrect selection, with a floor of zero per question. Unanswered questions earn zero points. The maximum is the number of correct options across all questions.

Submission must be checked before `expires_at`. A timed attempt submitted during the grace period records completion time capped at its stored deadline. An expired temporary record returns `410` while it exists. Once MongoDB removes it, a submission without a completed response returns `404`. Expired attempts with a completed response still support matching retries.

A matching retry can reorder answer entries or selected option IDs and can omit empty selections. Changed selections or a stale active attempt return `409`. If a write cannot be confirmed, retry the same attempt and answers after `503`. A confirmed result remains available if temporary cleanup fails.

Detailed results reconstruct question text, options, correct option IDs, and per-question points from the current form when its question version matches the saved result. Mismatched and older unversioned results return `questions: null` with their saved selections and totals.

### Editing questions, resetting results, and discarding attempts

| Endpoint | Behavior |
| --- | --- |
| `PUT /forms/{form_id}/questions` | Send `expected_questions_version` from the form and the full `questions` array. Use `[]` to clear it. A changed edit with saved results returns `409` with `confirmation_required` and `result_count` before cleanup. Resend the edit with `confirm: true` to delete those results and invalidate earlier attempts. |
| `DELETE /forms/{form_id}/responses?expected_results_revision=N` | Use `results_revision` from history. Delete all earlier results and discard earlier attempts while preserving the form's questions, version, metadata, and timestamps. Returns `204`. |
| `DELETE /forms/{form_id}/attempts/{attempt_id}` | Discard the temporary attempt. Returns `204` for an owned form even if the attempt was already removed. Completed results stay available. |

Question and option order are saved as supplied. A reorder is an edit. A request that only reorders correct-option IDs is a no-op, since those IDs represent a set. No-op edits preserve versions, timestamps, attempts, and results. An outdated question version returns `409` with the current version.

Edits and resets advance the results revision before cleanup. Old results disappear from history and old attempts become ineligible for submission at that point. Interrupted cleanup returns `503`. The next form or test write resumes cleanup. A reset retry can return `204` for the immediately preceding revision only if the stored operation type is a reset. A question edit that advanced the revision returns `409` to that reset request. Reload history after a revision change to get a new cursor.
