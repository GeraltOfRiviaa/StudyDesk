# StudyDesk Database Schema

## Purpose and status

This reference records the MongoDB design and current implementation details. The [original database diagram](design/database-schema.png) preserves the design history. Check the backend models and collection mappings before making changes.

### Naming differences

| Diagram | Current implementation |
|---|---|
| `archive` | `files` |
| `master_tags` | `tags` |

The diagram's container types are `note`, `archive`, `calendar`, and `form`. The current item and container models use `note`, `file`, `event`, and `form`. The Dashboard backend includes container CRUD, responsive layouts, and reference cleanup using the existing baseline index. See the [Dashboard checkpoint log](progress/dashboard-v1.md).

## Collections

### users

| Field | Type | Description |
|---|---|---|
| `_id` | ObjectId | Primary key |
| `username` | string | Unique, case-sensitive |
| `email` | string | Unique, stored entirely in lowercase |
| `password_hash` | string | Password hash |
| `onboarding` | object, optional | Walkthrough IDs in `completed` and an automatic display opt-out in `skipped`. New accounts start with an empty list and `skipped: false`. Missing progress defaults to skipped. |
| `created_at` | date | Creation date |
| `updated_at` | date | Last update |

Accounts use password authentication. Google sign-in handlers are deferred.

### notes

| Field | Type | Description |
|---|---|---|
| `_id` | ObjectId | Primary key |
| `user_id` | ObjectId | References users |
| `title` | string | Note title |
| `content` | string | Markdown content |
| `image_links_pending` | ObjectId or absent | Internal revision marker for unfinished embedded-image link synchronization |
| `tags` | ObjectId[] | References tags |
| `created_at` | date | Creation date |
| `updated_at` | date | Last update |

### files (archive in diagram)

| Field | Type | Description |
|---|---|---|
| `_id` | ObjectId | Primary key |
| `user_id` | ObjectId | References users |
| `title` | string | Display title |
| `filename` | string | Original file name. Duplicate names are allowed. |
| `storage_path` | string | Internal relative path generated as `{user_id}/{file_id}.{extension}`. |
| `mime_type` | string | MIME type |
| `size` | int | File size in bytes |
| `sha256` | string | Exactly 64 lowercase hexadecimal characters. Duplicate hashes are allowed and the field is unindexed. |
| `status` | string | `pending`, `ready`, or `deleting` |
| `tags` | ObjectId[] | References tags |
| `created_at` | date | Creation date |
| `updated_at` | date | Last update |

Only `title` and `tags` are user-editable. Public file models omit `storage_path`, `sha256`, and `status`.

### events

Events V1 uses one MongoDB document for an event or an entire repeating series. The backend calculates occurrences on demand from the original event and exposes authenticated CRUD, occurrence, and exclusion routes. See the [Events API](features/events.md#api).

| Field | Type | Description |
|---|---|---|
| `_id` | ObjectId | Primary key |
| `user_id` | ObjectId | References users |
| `title` | string | Required, nonblank, up to 150 characters |
| `description` | string or null | Nonblank when supplied, up to 600 characters. Defaults to `null` |
| `start_time` | BSON date | Required UTC instant. Model input must be timezone-aware |
| `duration_minutes` | BSON int, long, or null | Positive integer up to 2⁶³ − 1, or `null` for a point in time. Defaults to `null` |
| `timezone` | string | Required IANA timezone used for local recurrence dates and times |
| `repetition` | object or null | Embedded recurrence rule. Defaults to `null` |
| `exceptions` | string[] | Up to 300 distinct local dates in `YYYY-MM-DD` form. Defaults to `[]`. Requires repetition when populated |
| `reminders` | int[] | Up to five distinct lead times from 0 to 40,320 minutes. `0` means at the start. Defaults to `[]` |
| `tags` | ObjectId[] | Up to 100 distinct references to tags. Defaults to `[]` |
| `created_at` | BSON date | UTC creation timestamp |
| `updated_at` | BSON date | UTC last update timestamp |

`EventCreate` rejects past starts. `EventUpdate.apply_to()` validates a patch against the stored `EventDB`. Omitted fields keep their values, including historical start times. Changing a start requires a current or future instant. Missing duration reads as `null`, and an explicit `duration_minutes: null` clears the stored duration. A supplied recurrence rule replaces the previous rule. Send `repetition: null` and `exceptions: []` together when removing recurrence from an event with exclusions.

`EventDB.to_mongo()` writes the document shape above. `EventPublic` exposes the event ID as `id` and omits the owner ID. Event writes use the authenticated owner's ID, validate newly assigned tags, and acquire the existing single-process per-user mutation lock. Series deletion cleans up Links before removing the event.

The embedded `EventRepetition` model stores `repetition_type`, an `interval` from 1 to 365 that defaults to 1, `target_day` for distinct weekly weekdays, and `until`. MongoDB stores the inclusive `until` as a local `YYYY-MM-DD` string or `null` for indefinite repetition. An occurrence exclusion modifies the original document's `exceptions` array. The series retains its links and tag references.

The Library, tag usage and cleanup, Links, bulk operations, and account deletion all reach `events` through the shared item collection mapping. Events use the baseline `events_owner_tags` and `events_owner_updated_id` indexes. Tag cleanup removes the tag reference from Events before deleting the tag. Link and Event deletion verify ownership, and account deletion removes the user's dependent documents before removing the user account. Standalone MongoDB applies these writes separately, so a failed multi-collection cleanup can need a retry.

#### Calculating occurrences

`get_occurrences(event, range_start, range_end)` returns calculated `EventOccurrence` records in ascending UTC start order. Each record contains the event ID, the occurrence's local calendar date, and its UTC start and end. The event document remains the source of metadata, and the service performs no database reads or writes.

- The original start fixes the local anchor date and wall-clock time. Daily intervals count from that date. Weekly intervals count from its Monday-start week and include only selected weekdays. The original start appears only if it matches the rule. Monthly and yearly rules preserve the original day, skipping invalid dates such as February 31 or February 29 in a non-leap year.
- `until` includes the given local date. `null` allows the series to continue indefinitely. `exceptions` removes specific local dates from results, including historical occurrences. A rule change can leave stored exclusions that no longer match the schedule.
- Generated starts use the event's IANA timezone. The service skips nonexistent local times during clock changes and uses the first instant (`fold=0`) for ambiguous wall times. When the original occurrence qualifies, it keeps its stored UTC instant even if it is in the second fold. Durations are added in UTC as elapsed minutes.
- Query bounds must be aware UTC datetimes with the start before the end. Ranges are half-open and span at most 366 days. An occurrence with a duration overlaps when its start is before the range end and its end is after the range start. A point has a `null` end and qualifies when its start is on or after the lower bound and before the upper bound. Only durations extend the service’s lookback for already-running occurrences.
- The calculation checks at most 10,000 scheduled candidates per event, including candidates examined in the extra local dates used around UTC boundaries. Invalid bounds, too many candidates, and an overlapping occurrence end beyond Python's datetime range raise `ValueError`. A failed calculation returns no partial list.

`is_occurrence_date(event, occurrence_date)` checks the underlying schedule, including its start, inclusive cutoff, and DST rules. It accepts a Python `date` and returns `True` for a valid date even if that date is already in `exceptions`. The API uses it to validate new exclusions and to recognize active dates during restoration. A saved stale exclusion can still be removed after a rule change. The helper also recognizes the local start date of a one-time event.

The occurrence endpoint queries owner-scoped event documents with starts before the window end. It checks one-time durations and conservatively bounds a finite series using the inclusive local cutoff, a timezone allowance, and the duration. Indefinite series can qualify regardless of their age. The recurrence service then calculates exact overlaps. MongoDB stores neither occurrence pages nor their cursors.

### forms

| Field | Type | Description |
|---|---|---|
| `_id` | ObjectId | Primary key |
| `user_id` | ObjectId | References users |
| `title` | string | Form title |
| `description` | string or null | Optional form description |
| `questions` | object[] | Embedded form_questions in editing order; may be empty |
| `questions_version` | int | Revision of the question content; increases when questions or answers change, not when metadata changes |
| `results_revision` | int | Nonnegative revision bounded by BSON's signed 64-bit integer range. Advances on a question edit or result reset. Missing means revision `0`. |
| `results_cleanup` | object or absent | Latest revision-changing operation, with `operation` set to `question_edit` or `result_reset` and a boolean `pending`. The operation type stays stored after cleanup. |
| `tags` | ObjectId[] | References tags |
| `time_to_finish` | int or null | Optional time limit from 1 to 36,000 seconds. Null means untimed. |
| `created_at` | date | Creation date |
| `updated_at` | date | Last update |

### form_attempts

Each successful test start stores one temporary attempt record. The start response contains a shuffled copy of the questions and options with their stable IDs. The stored form keeps its authored order. The attempt record stores the question version, results revision, and server timing. The shuffled order, draft answers, and correct option IDs are absent from the attempt record.

| Field | Type | Description |
|---|---|---|
| `_id` | ObjectId | Primary key, returned to the client as `attempt_id` |
| `form_id` | ObjectId | References the form |
| `user_id` | ObjectId | References the authenticated owner |
| `questions_version` | int | Form's question version at start |
| `results_revision` | int | Form's results revision at start. Missing means revision `0`. |
| `started_at` | date | Server start time in UTC |
| `deadline` | date or null | Timed test cutoff, calculated from `started_at` and the form's time limit at start |
| `expires_at` | date | Timed deadline plus 10 seconds, or 24 hours after start for an untimed test |

MongoDB's expiry index removes abandoned attempts asynchronously. Discarding an attempt through the API removes its temporary record immediately. Submission checks server time against `expires_at` and verifies both revisions against the form. After MongoDB confirms the completed response, submission removes the temporary attempt. Matching retries can repeat cleanup if the original delete failed.

### form_responses

Each completed attempt stores one response document. MongoDB's unique `_id` prevents duplicate responses. Matching submission retries return the saved result and can retry temporary-attempt cleanup. Form and account deletion clean up stored responses.

| Field | Type | Description |
|---|---|---|
| `_id` | ObjectId | Primary key, equal to the original attempt ID for CP4 responses |
| `form_id` | ObjectId | References forms |
| `user_id` | ObjectId | References users |
| `questions_version` | int | Version validated at submission, absent on older documents |
| `results_revision` | int | Results revision validated at submission. Missing means revision `0`. |
| `answers` | object[] | Embedded form_answer objects |
| `earned_points` | int | Exact points earned, absent on older documents |
| `max_points` | int | Exact points available, absent on older documents |
| `score` | number | Percentage score (0–100), rounded to two decimal places |
| `result` | string or null | Optional legacy field. The current API derives question details from the form and saved answers. |
| `finish_time` | int or null | Whole elapsed seconds, capped at the deadline for timed attempts |
| `created_at` | date | Creation date |

History and replay read only the form's current results revision. History sorts by `created_at` descending with `_id` descending as the tie-breaker. Within the current revision, result details use the form's questions and options when the stored question version matches. The response document stores selections and exact point totals without a question snapshot. Older response documents can be read without a backfill.

A changed question edit or result reset advances `results_revision` before deleting older responses and temporary attempts. The cleanup can resume after a partial failure. Once cleanup finishes, the stored operation still distinguishes a completed reset retry from a revision advanced by a question edit.

### links

| Field | Type | Description |
|---|---|---|
| `_id` | ObjectId | Primary key |
| `user_id` | ObjectId | References users |
| `item_a_id` | ObjectId | Polymorphic item reference |
| `item_a_type` | string | Type of item A |
| `item_b_id` | ObjectId | Polymorphic item reference |
| `item_b_type` | string | Type of item B |
| `created_at` | date | Creation date |
| `manual` | boolean or absent | Manual origin. Missing means `true` for compatibility with existing links. |
| `automatic` | boolean or absent | Embedded-image origin. Missing means `false`. |

A typed pair keeps one link document. An automatic origin is valid for a Note and an owned ready PNG or JPEG File referenced by its Markdown. A document can carry both origins. The Note's `image_links_pending` marker is written with content and cleared after the separate link changes are acknowledged. Reference reads can replay an unfinished synchronization. See the [editor data flow](features/markdown-editor.md#automatic-references).

### containers

| Field | Type | Description |
|---|---|---|
| `_id` | ObjectId | Primary key |
| `user_id` | ObjectId | References users |
| `title` | string | Container title, 1–150 characters |
| `type` | string | Immutable item type. One of `note`, `file`, `event`, or `form`. |
| `view` | string | Immutable view. Notes, files, and forms support `table`, `catalog`, and `single`. Events support `single` and `calendar`. |
| `filter_tags` | ObjectId[] | Up to 100 distinct references to tags. Defaults to an empty list. |
| `filter_match` | string or null | Null applies no tag restriction. `none` matches only untagged items. `any`, `all`, and `exact` require at least one tag. |
| `filter_query` | string | Title search for table and catalog, up to 150 characters. Defaults to an empty string. |
| `sort` | string | Table and catalog accept `updated_at`, `created_at`, `title`, and `tags`. Defaults to `updated_at`. Tag sort uses the first alphabetical owned tag name and groups items with no resolvable tags at the end. |
| `order` | string | Table and catalog accept `asc` and `desc`. Defaults to `desc`. |
| `item_id` | ObjectId or null | Optional item reference for single view. The container's `type` identifies the item collection. Defaults to null. |
| `layout` | object | Embedded desktop, tablet, and mobile grid rectangles |
| `created_at` | date | Creation date |
| `updated_at` | date | Last update |

Table, catalog, and calendar accept tag filtering. When creating a container with filter tags and an omitted match, the mode defaults to `any`. Single view keeps the default filter and sort values. Calendar keeps the default search and sort values.

### tags (master_tags in diagram)

| Field | Type | Description |
|---|---|---|
| `_id` | ObjectId | Primary key |
| `user_id` | ObjectId | References users |
| `name` | string | Display name. An account can have several tags with the same name. |
| `color` | string | Tag color |
| `created_at` | date | Creation date |
| `updated_at` | date | Last update |

## Embedded objects

These are nested inside parent documents, not separate MongoDB collections.

### repetition

Parent: `events.repetition`.

| Field | Type | Description |
|---|---|---|
| `repetition_type` | string enum | `daily`, `weekly`, `monthly`, `yearly` |
| `interval` | int | Integer from 1 to 365. Defaults to `1` |
| `target_day` | string enum[] | Distinct `mo`, `tu`, `we`, `th`, `fr`, `sa`, `su`. Weekly rules require at least one weekday. Other rules use `[]` |
| `until` | string or null | Inclusive local date in `YYYY-MM-DD` form. Can equal the starting local date. Defaults to `null` for indefinite repetition |

### form_questions

Parent: `forms.questions[]`.

| Field | Type | Description |
|---|---|---|
| `id` | int | Stable question ID, unique within the form |
| `input_type` | enum | `single_choice`, `multiple_choice`, `true_false` |
| `title` | string | Question title |
| `options` | object[] | Embedded form_options in editing order |
| `correct_options` | int[] | Correct option IDs within the question; excluded from test-taking projection |
| `created_at` | date | Creation date |
| `updated_at` | date | Last update |

### form_options

Parent: `forms.questions[].options[]`.

| Field | Type | Description |
|---|---|---|
| `id` | int | Stable option ID, unique within the question |
| `answer` | string | Answer text |
| `description` | string or null | Optional option description |

### form_answer

Parent: `form_responses.answers[]`.

| Field | Type | Description |
|---|---|---|
| `question_id` | int | References embedded question ID |
| `option_ids` | int[] | Selected option IDs within the question; empty array for unanswered questions |

### layout

Each entry under `containers.layout` (`desktop`, `tablet`, `mobile`) is an independent rectangle in grid units.

| Field | Type | Description |
|---|---|---|
| `x` | int | Nonnegative horizontal position |
| `y` | int | Nonnegative vertical position |
| `w` | int | Width |
| `h` | int | Height |

The API requires strict integers, nonnegative coordinates, positive dimensions, a maximum height of 900 units, and right and bottom edges at or below 27,000. Layout writes check collisions within each breakpoint for the current owner. Creation requires all three rectangles and their current version tokens. A layout patch replaces the submitted rectangles and preserves omitted breakpoints. The API allows up to 30 containers per owner.

Dashboard renders 12 desktop, 6 tablet, and 2 mobile columns. It switches to tablet at a measured grid width of 640 px and desktop at 1,024 px. View-specific pixel sizing, the 100-unit tile height limit, and the 3,000-row editing limit are frontend rules. Saved rectangles that exceed presentation limits remain readable. Proposed repairs require an explicit Save, and tiles without a valid placement appear in the recovery list. [Dashboard geometry](progress/dashboard-v1.md#cp101--responsive-grid-geometry-validation-and-layout-recovery)

## Relationships

| Parent | Related data | Relationship |
|---|---|---|
| users | notes, files, events, forms, links, containers, tags, form_attempts, form_responses | One-to-many ownership via user_id |
| tags | notes, files, events, forms | Referenced through tags arrays |
| tags | containers | Referenced through filter_tags |
| notes, files, events, forms | containers | Optionally referenced through `type` and `item_id` in single view |
| forms | form_responses | One-to-many via form_id |
| forms | form_attempts | One-to-many via form_id, with temporary attempt records |
| forms | questions and options | Embedded |
| form_responses | answers | Embedded |
| events | repetition, exceptions, reminders | Embedded |
| containers | layout | Embedded |
| items | links | Polymorphic references to either endpoint |

## Baseline indexes

The FastAPI lifespan initializes these 19 secondary indexes on ten collections. MongoDB also creates its standard `_id_` index for each collection. Simple (binary) collation is explicit on each baseline index except the tag name sort.

| Collection | Index name | Ordered keys | Purpose |
|---|---|---|---|
| `users` | `users_email_unique` | `email: 1` | Unique email identity after registration and profile writes lowercase the complete address |
| `users` | `users_username_unique` | `username: 1` | Unique, case-sensitive username for registration and username/password login |
| `tags` | `tags_owner_name_id` | `user_id: 1, name: 1, _id: 1` | Tag Library name order and cursor with English collation, strength 2. Duplicate names are allowed. |
| `tags` | `tags_owner_updated_id` | `user_id: 1, updated_at: -1, _id: -1` | Owner and date keys for Tag Library updated-date reads with matching simple collation |
| `notes`, `files`, `events`, `forms` | `<collection>_owner_tags` | `user_id: 1, tags: 1` | Owner-scoped tag membership filters and reference cleanup |
| `notes`, `files`, `events`, `forms` | `<collection>_owner_updated_id` | `user_id: 1, updated_at: -1, _id: -1` | Owner prefix and owner-scoped updated-date reads with an ID tie-breaker |
| `links` | `links_pair_unique` | `user_id: 1, item_a_type: 1, item_a_id: 1, item_b_type: 1, item_b_id: 1` | Unique canonical typed pairs and left-endpoint lookups through the prefix |
| `links` | `links_owner_b` | `user_id: 1, item_b_type: 1, item_b_id: 1` | Right-endpoint lookups for bidirectional reads and cleanup |
| `containers` | `containers_owner_filter_tags` | `user_id: 1, filter_tags: 1` | Owner-prefix retrieval and owner-scoped tag reference cleanup |
| `form_responses` | `form_responses_owner_form_created` | `user_id: 1, form_id: 1, created_at: -1` | Owner-scoped cleanup and response history |
| `form_responses` | `form_responses_form` | `form_id: 1` | Form dependency checks and cleanup by form ID, which is outside the owner prefix |
| `form_attempts` | `form_attempts_owner_form` | `user_id: 1, form_id: 1` | Owner-scoped account and form cleanup |
| `form_attempts` | `form_attempts_expiry` | `expires_at: 1` | TTL index with `expireAfterSeconds: 0` for automatic attempt cleanup |

Only the two user identity indexes and the canonical link pair index are unique. Startup creates missing collections as empty, indexed collections. Forms CRUD and response cleanup use the existing baseline indexes.

MongoDB indexes the individual values of each `tags` or `filter_tags` array. These multikey indexes can narrow membership queries. Multi-tag and exact-array filters may still require fetching and checking documents. For owner-only Library reads sorted by `updated_at`, each collection applies the cursor and limits its sorted results to one page plus one row. The final global sort after `$unionWith` merges the candidates in date, type, and ID order.

Tag sorting computes the first owned tag name by joining to the tags collection after the item filters. The key stays in the query and cursor. Catalog listings project the existing event and form descriptions from the same item aggregation.

Title and tag searches use case- and diacritic-insensitive substring matching on the stored text. The owner prefix can limit candidates, and MongoDB evaluates the generated regex against their titles or names. [Search behavior](localization-v1.md#search) The occurrence API calculates schedules from owner-scoped Event candidates. The current baseline does not include dedicated calendar or recurrence indexes. [Occurrences](features/events.md#api)

Run the [read-only deployment preflight](deployment.md#database-index-deployment) before starting the updated API against an existing database.

## Implementation guidance (agreed design direction)

The following rules supplement the diagram; they are not claims that future features are already implemented.

- Main Library item types are notes, files, events and forms. Use the existing collection mapping rather than duplicating collection names.
- Common item fields are `_id`, `user_id`, `title`, `tags`, `created_at` and `updated_at`.
- Shared creation and update helpers can prepare common fields; type-specific routers remain responsible for validation and persistence of their own fields. Never allow updates to change ownership, IDs or creation timestamps.
- Scope item retrieval, modification and deletion to the authenticated user.
- Links are bidirectional. Remove links referencing deleted items on either side.
- Form creation stores an empty questions array and sets `questions_version` to `1`. Metadata updates preserve both the stored questions and the version, along with existing responses.
- A question replacement checks its expected question version and requires confirmation if it changes the form and current results exist. A changed replacement advances both revisions. A result reset advances only `results_revision`.
- Both operations set `results_cleanup.pending` in the same form update that advances the revision. Cleanup removes older owned attempts before older owned responses, then clears `pending` while keeping the operation type. A later form or test write can resume interrupted cleanup. A delayed reset retry whose expected revision is one behind returns success only if the persisted latest operation is `result_reset`.
- Individual and bulk form deletion check for responses with an inconsistent owner before writing. They then delete owned typed links, responses, and attempts before deleting the form. Embedded questions and options disappear with the form itself.
- Account deletion checks owned form IDs in batches of 100 before starting cleanup. It purges owned links, responses, and attempts before forms and deletes the account record last. A multi-collection deletion can partially succeed. Retry after a `503` to finish cleanup.
- Form editing and test-taking must use appropriate separate response models/projections. Never expose correct answers in test-taking responses.
- Individual, bulk, and account deletion use the shared file deletion service to remove the stored binary, associated links, and metadata. Recovery retries interrupted deletions.
- Event reminders are embedded in the diagram; any future external scheduled jobs will require separate cleanup.
- Tag deletion removes references from item tags and container filter tags. The container update removes the selected IDs and clears `filter_match` to null when the last filter tag is removed. Item deletion clears `item_id` on matching owner-scoped single-view containers before removing item metadata. Both operations preserve the container and its layout.
- Item and tag deletion settle pending container writes under the shared account lock before cleanup. A delayed settings write uses the original container timestamp as a guard, and cleanup advances that timestamp. An uncertain recovery blocks deletion with `503` so it can be retried.
- Account deletion must cover all owned collections and future external storage.
- MongoDB references do not automatically enforce foreign keys or cascade deletion. Handle dependency cleanup and partial failures explicitly.

## Open design details

The diagram does not specify all validation rules, defaults, indexes, file size units, or storage implementation. Do not invent these as established requirements. Consult current code and confirm unresolved decisions before implementing new features.
