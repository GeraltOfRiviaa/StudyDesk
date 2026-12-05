# Database queries and workflows

This catalog includes implemented and planned item workflows. The API serves interactive documentation at `/docs` and the OpenAPI schema at `/openapi.json`.

- `GET /library` returns cursor pages. `GET /notes/` returns a list with `X-Has-More` and, when applicable, `X-Next-Cursor`.
- Tag pickers use cursor pages from `GET /tags/library`. `POST /tags/lookup` resolves up to 100 owned IDs per request.
- `POST /notes/` returns `inserted_id`. The client uses it to create selected links through `POST /links/`.
- Title and tag name searches use escaped case-insensitive substring regex.

## Users

- **F1** Check whether a lowercased email is already in use at registration or profile update.
- **F2** Find a user by their ID
- **F3** Find a user by their case-sensitive username during password login.
- **A1** Create a new user
- **C1** Change user details


## Notes

- **F1** Show everything of that type (tag or not)
- **F2** Show only items with no tags
- **F3** Show items that have at least one of the chosen tags
- **F4** Show items that have all of the chosen tags
- **F5** Show items that have exactly the chosen tags and no others
- **F6** Search by title: the user types a word and gets items whose title contains it (can be combined with tags)
- **F7** Get one item by its ID
-  **A1** Create a new item (check its tags first to see if they exist or need to be created)
- **C1** Edit an item 
- **C2** Add or remove one tag/link on an item
- **D1** Delete an item (and its links)

## Files (planned)

- **F1** Show everything of that type (tag or not)
- **F2** Show only items with no tags
- **F3** Show items that have at least one of the chosen tags
- **F4** Show items that have all of the chosen tags
- **F5** Show items that have exactly the chosen tags and no others
- **F6** Search by title: the user types a word and gets items whose title contains it (can be combined with tags)
- **F7** Get one item by its ID
-  **A1** Create a new item (check its tags first to see if they exist or need to be created)
- **C1** Edit an item (title, content, tags, event times)
- **C2** Add or remove one tag/link on an item
-  **D1** Delete an item (its links and file from disk)

## Events

| Method and path | Request | Success |
|---|---|---|
| `POST /events/` | Event fields, including an aware start datetime and an IANA timezone. Starts must be current or future | `201` with `{inserted_id}` |
| `GET /events/` | Optional `q`, `ids`, `tags`, `match`, `sort`, `order`, `limit`, and `cursor`. The default limit is 50 and the maximum is 100 | `200` with event summaries and cursor headers |
| `GET /events/{event_id}` | Event ID | `200` with the full public event |
| `PATCH /events/{event_id}` | Fields to update on the whole event or series. Omitted fields keep their values | `200` with the updated public event |
| `DELETE /events/{event_id}` | Event ID | `200` with `{deleted: 1}` after removing the event and its links |
| `GET /events/occurrences` | UTC `range_start` and `range_end`, plus optional `limit` and `cursor`. The default limit is 100 and the maximum is 250 | `200` with calculated occurrences and cursor headers |
| `PUT /events/{event_id}/exceptions/{occurrence_date}` | Local date in `YYYY-MM-DD` form | `200` with the public event after exclusion |
| `DELETE /events/{event_id}/exceptions/{occurrence_date}` | Local date in `YYYY-MM-DD` form | `200` with the public event after restoration |

All routes require the `access_token` session cookie. Browser mutations follow the same origin checks as other item routes. The API returns `404` for missing or foreign events, `400` for missing or foreign assigned tags, and `422` for invalid input, schedule conflicts, or calculation limits. A `503` during a write can mean the outcome is uncertain. Refresh the event or check the list before retrying. If link cleanup is interrupted, retry deletion to finish it.

Both lists return `X-Has-More` and send `X-Next-Cursor` only when another page is available. Pass that cursor with the same filters or exact UTC bounds. Occurrence pages are ordered by UTC start time and then event ID. The cursor is scoped to the owner and window. Changes to events between requests can change subsequent pages.

Each occurrence contains `event_id`, `occurrence_date`, `start_time`, `end_time`, `title`, `description`, `tags`, `timezone`, `reminders`, and `is_repeating`. The range is half-open and includes earlier starts that still overlap it. Per request, the window can span at most 366 days and expand at most 250 candidate event documents and 20,000 calculated occurrences. CP2 also limits each event to 10,000 scheduled candidates. An exceeded limit returns `422` without a partial page. The candidate query has a three-second MongoDB execution limit.

Create and update validate newly added exclusions against the resulting schedule. A series edit can leave existing exclusions on dates that no longer occur. The restore endpoint can remove such a date. Excluding an already saved date or restoring an already active date leaves `updated_at` unchanged. The event stores up to 300 exclusions. See the [database schema and recurrence rules](database-schema.md#events).

The unified `GET /library` includes Events by default and accepts `collections=events` for Event-only queries. Each row represents a stored event or series. Shared bulk requests identify an Event with `{ "type": "event", "id": "<event_id>" }`. Tag usage counts include Events, and tag deletion clears their references. Shared Link routes connect owned Event documents in either direction and preserve those links when an occurrence is excluded. Individual, bulk, and account deletion remove the stored series and its links.

#### Event editor

1. The shared modal starts with the browser timezone, a 60-minute duration, and blank start fields. Editing an existing Event loads its details and links. The editor uses Temporal to convert local input to UTC, rejects DST gaps, and preserves unchanged stored instants.
2. Creation writes metadata first and uses the returned ID to synchronize links. An edit sends changed fields only, including the ordered tag IDs. If a link write fails after metadata is confirmed, the editor keeps the saved details and lets you retry the pending links.
3. Exclude and Restore write the local date immediately against the saved schedule and preserve the form draft. An uncertain update, exclusion, or deletion is checked by reading back the Event. If readback fails, use the reload action before writing again. An uncertain create keeps the input visible and asks you to check the Library before attempting another creation.

The editor uses the shared account-scoped refresh lifecycle for Library and tag queries. The Event document remains the source of recurrence rules, exclusions, and reminder offsets.

#### In-app reminders

1. The authenticated layout starts one reminder monitor per tab. It uses `GET /events/occurrences` and verifies the active account before and after the full paginated read. The monitor checks a window from 24 hours ago through 28 days and five minutes ahead. It subtracts each offset from the occurrence's UTC start, using the Event timezone only to display the start. Repeating events, DST, and exclusions use the server's calculated schedule.
2. The monitor checks at the next known due time or after five minutes, whichever comes first. It also checks on return to a visible tab, reconnect, clock correction, or settlement of a relevant Event write. A documented calculation-limit response can split the window into smaller ranges at least one day long. One refresh uses up to 100 occurrence requests and a 30-second deadline for its reads. On failure it discards incomplete data and retries with a delay from 30 seconds up to five minutes.
3. StudyDesk shows one reminder toast at a time. Three or more due reminders share a summary. Reminders more than one minute late are labeled missed. An individual toast opens the Event editor. The monitor records delivery only when the toast enters the viewport and clears its work on logout or session expiration.
4. The browser keeps delivery IDs per account for seven days. The ID combines the Event ID, UTC occurrence start, offset, and due time. Web Locks help tabs in the same browser deliver a reminder once. Browsers without Web Locks use the focused tab and check shared storage. If storage is unavailable, deduplication lasts for the active tab session. Auth changes made outside StudyDesk are detected on the next verified refresh.

Delivery requires an open, signed-in, visible StudyDesk tab and a reachable API. Reopening StudyDesk can recover missed reminders from the previous 24 hours. The Calendar View belongs to the future Containers stage.

## Forms (planned)

- **F1** Show everything of that type (tag or not)
- **F2** Show only items with no tags
- **F3** Show items that have at least one of the chosen tags
- **F4** Show items that have all of the chosen tags
- **F5** Show items that have exactly the chosen tags and no others
- **F6** Search by title: the user types a word and gets items whose title contains it (can be combined with tags)
- **F7** Get one item by its ID
-  **A1** Create a new item (check its tags first to see if they exist or need to be created)

- **C1** Edit an item (title, content, tags, event times)
- **C2** Add or remove one tag/link on an item
-  **D1** Delete an item (and its links)

### Form Responses

- **F1** Find sets of answers to a form (sorted from newest)
- **F2** Find latest set of answers to a form
- **A1** Save a submitted form answers set
- **D1** Delete a set of answers from a form
- **D2** Delete all sets of answers from a form

### Form Questions

- **F1** Find a question input types
- **A1** Add a question
- **A2** Add set of questions
- **C1** Change question fields
- **D1** Delete a question
- **D2** Delete all questions


## Links

- **F1** Get every link connected to one item
- **F2** Check whether two items are already linked
- **A1** Create a link between two items (check both exist, belong to the user, and aren't already linked)
- **D1** Delete a link by its link ID.

## Containers (planned)

- **F1** Get all of a user's containers (runs every time the dashboard opens)
- **F2** Get one container
- **F3** Get what a container shows: take its chosen tags and run the matching tag list below 
- **A1** Create a container (check that its chosen tags belong to the user)
- **C1** Change a container (title, chosen tags, position and size)
- **C2** Save new positions of several containers at once after dragging them around
- **D1** Delete a container without touching the items or tags inside it


## Tags

- **F1** Browse a user's tags in bounded pages.
- **F2** Find tags by their display name. Multiple tags may share the same name and are identified by their IDs.
- **F3** Check that a list of tags really belongs to the user. Takes the user plus a list of tag IDs. It checks that every ID in the list exists and belongs to that user (find those IDs, then compare the count). It runs before saving an item or container with tags.
- **A1** Create a new tag
- **C1** Rename a tag or change its colour
- **D1** Delete a tag



## Additional

- **F1** Show items of all types together in one list

