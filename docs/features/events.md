# Events and calendar

Events support one-time or recurring schedules, optional duration, exclusions, and in-app reminders. A series occupies one Library row. Calendar containers use calculated occurrences for the visible month.

## Create and edit events

Each event or repeating series has one Library row. Use the **Event** filter under **Types** to show only Events. The Library's bulk actions can add or clear tags, remove links, and delete selected series.

1. Choose **Add item → Event**. Enter a title, a date in `YYYY-MM-DD`, and a 24-hour time in `HH:mm`. The calendar and clock buttons can fill those fields. The editor starts in your browser’s timezone. Changing only the timezone keeps the exact UTC start instant and updates the displayed local date and time. Pick a valid local time if the clock skips the one you entered. Leave **No duration** for a point in time, or set a duration to see the calculated end. An existing duration can be removed in the same control.
2. Turn on **Repeat** for a daily, weekly, monthly, or yearly series. Set the interval and, for weekly repetition, choose one or more weekdays. A series can continue indefinitely or end on an inclusive local date.
3. Use **Reminders** to add up to five distinct offsets, from **At event start** to 28 days before. **Custom offset** lets you combine days, hours, and minutes. Use the **Tags** picker to label the Event and the **Links** picker to connect it to Notes, Forms, Files, or other Events. Choose **Create** to save. When creating or editing a Tag, choose a color swatch or enter a six-digit hex color such as `#3b82f6`.
4. Open an Event to see its schedule in the saved timezone, including the end date for multi-day events, recurrence, and configured reminders. Turn off **View** to edit. **Save changes** applies edits to the whole series. Under **Excluded dates**, enter a date from the saved schedule and choose **Exclude** to skip it. Choose **Restore** next to a saved exclusion to remove it. Excluding or restoring a date leaves any other edits in your draft. Turning off repetition asks before clearing saved exclusions.
5. To remove an Event, turn off **View**, choose **Delete**, and confirm. This removes the whole series and its links. If StudyDesk cannot confirm a creation, check the Library for the Event before submitting another one.

Reminders appear inside an open, visible, signed-in StudyDesk tab when the API is reachable. Individual toasts show when the Event starts relative to now and offer **Open Event**. Reopening the app can surface undelivered reminders from the previous 24 hours. Delivery history belongs to that account in the current browser.

## API

| Method and path | Request | Success |
|---|---|---|
| `POST /events/` | Event fields, including an aware start datetime and an IANA timezone. Starts must be current or future. Omit `duration_minutes` or send `null` for a point Event | `201` with `{inserted_id}` |
| `GET /events/` | Optional `q`, `ids`, `tags`, `match`, `sort`, `order`, `limit`, and `cursor`. The default limit is 50 and the maximum is 100 | `200` with event summaries and cursor headers |
| `GET /events/{event_id}` | Event ID | `200` with the full public event |
| `PATCH /events/{event_id}` | Fields to update on the whole event or series. Omitted fields keep their values. `duration_minutes: null` clears the duration | `200` with the updated public event |
| `DELETE /events/{event_id}` | Event ID | `200` with `{deleted: 1}` after removing the event and its links and clearing single-view references |
| `GET /events/occurrences` | UTC `range_start` and `range_end`, plus optional `tags`, `match`, `limit`, and `cursor`. The default limit is 100 and the maximum is 250 | `200` with calculated occurrences and cursor headers |
| `GET /events/{event_id}/next-occurrence` | Event ID | `200` with the first occurrence starting at or after the current UTC time, or `null` when the event has no future start |
| `PUT /events/{event_id}/exceptions/{occurrence_date}` | Local date in `YYYY-MM-DD` form | `200` with the public event after exclusion |
| `DELETE /events/{event_id}/exceptions/{occurrence_date}` | Local date in `YYYY-MM-DD` form | `200` with the public event after restoration |

All routes require the `access_token` session cookie. Browser mutations follow the same origin checks as other item routes. The API returns `404` for missing or foreign events, `400` for missing or foreign assigned tags, and `422` for invalid input, schedule conflicts, or calculation limits. A `503` during a write can mean the outcome is uncertain. Refresh the event or check the list before retrying. If link cleanup is interrupted, retry deletion to finish it.

Both lists return `X-Has-More` and send `X-Next-Cursor` only when another page is available. Pass that cursor with the same effective filters and, for occurrence pages, the same exact UTC bounds. Occurrence pages are ordered by UTC start time and then event ID. The calendar applies the [Library tag filters](library.md#query-parameters) to the owned event candidates before expanding them. Changes to events between requests can change subsequent pages.

Each occurrence contains `event_id`, `occurrence_date`, `start_time`, `end_time`, `title`, `description`, `tags`, `timezone`, `reminders`, and `is_repeating`. A point occurrence has `end_time: null` and qualifies when `range_start <= start_time < range_end`. Events with durations can also qualify when they start earlier and still overlap the range. Per request, the window can span at most 366 days and expand at most 250 candidate event documents and 20,000 calculated occurrences. Each event is also limited to 10,000 scheduled candidates. An exceeded limit returns `422` without a partial page. The candidate query has a three-second MongoDB execution limit.

Create and update validate newly added exclusions against the resulting schedule. A series edit can leave existing exclusions on dates that no longer occur. The restore endpoint can remove such a date. Excluding an already saved date or restoring an already active date leaves `updated_at` unchanged. The event stores up to 300 exclusions. See the [database schema and recurrence rules](../database-schema.md#events).

The unified `GET /library` includes Events by default and accepts `collections=events` for Event-only queries. Each row represents a stored event or series. Shared bulk requests identify an Event with `{ "type": "event", "id": "<event_id>" }`. Tag usage counts include Events, and tag deletion clears their references. Shared Link routes connect owned Event documents in either direction and preserve those links when an occurrence is excluded. Individual, bulk, and account deletion remove the stored series and its links.

## Backend request flow

1. The routes in [`routers/events.py`](../../backend/routers/events.py) use `get_current_user` for reads and `get_account_writer` for writes. FastAPI validates path and query arguments and passes JSON bodies to `EventCreate` or `EventUpdate`. The write dependency coordinates changes under the shared account lock.
2. [`core/events.py`](../../backend/core/events.py) validates assigned tags through `validate_tag_ids` and writes the owner-scoped Event. `EventUpdate.apply_to()` merges a patch with the stored `EventDB` before validation. `EventDB.to_mongo()` serializes the UTC instant and embedded rules, while `EventPublic` shapes the JSON returned to clients. See the [Event model and storage rules](../database-schema.md#events).
3. `occurrence_page()` queries MongoDB for owned candidates that may overlap the UTC window. It passes their schedules to `get_occurrences()` in [`core/event_occurrences.py`](../../backend/core/event_occurrences.py). The core service orders the calculated results by start and Event ID, then the route returns the requested page with its cursor headers. The same schedule rules validate new exclusions.
4. [`core/collections.py`](../../backend/core/collections.py) maps the `event` item type to `events`. Library reads, tag usage and cleanup, typed Link endpoints, and bulk operations use that mapping. Shared deletion helpers remove links before deleting the Event. Account cleanup removes the owned documents and links, and tag cleanup removes tag IDs from the Event documents before deleting the tag.

## Event editor

1. The Library row, **Add item** menu, and linked badges use `openItem()` in the shared item modal provider. The renderer opens `EventCreateModal` or `EventUpdateModal`. Creation starts with the browser timezone and no duration. Editing uses `useEventQuery()` to load the saved Event and its links.
2. `EventDateInput` and `TimePartsPopover` fill ISO dates and `HH:mm` times. The numeric popover also commits optional duration and custom reminder offsets. `EventFields` passes the draft to `eventFormSchema()` and `prepareEventWrite()`. Temporal rejects DST gaps and preserves an unchanged stored instant, including the later instant at a repeated clock time. A timezone-only change updates the displayed date and time and omits `start_time` from the PATCH. The Event API client uses the existing cookie-authenticated request helper.
3. Create saves metadata first and passes the returned ID to `syncItemLinks()`. Updates send only changed fields, including ordered tag IDs. `useEventWork()` guards duplicate submissions and runs writes through `runModalWrite()`, which refreshes account-scoped Library and tag queries after settlement. If a link write fails after metadata is confirmed, the editor keeps the saved details and lets the user retry pending links.
4. `EventExclusions` calls the exclusion endpoint with the selected local date. The result refreshes the saved schedule and its detail query while retaining other draft fields. An uncertain update, exclusion, or deletion triggers an Event readback. If readback fails, the editor requires a reload before another write. An uncertain create keeps the draft visible and directs the user to check the Library before attempting another creation.

Source files include the [shared modal provider](../../frontend/src/providers/ItemModalProvider.jsx), [Event components](../../frontend/src/components/events), [Event form validation](../../frontend/src/lib/eventFields.js), [Event queries and writes](../../frontend/src/hooks/useEventWork.js), and [Event API client](../../frontend/src/api/eventsApi.js).

## In-app reminders

1. The authenticated layout starts one reminder monitor per tab. It uses `GET /events/occurrences` and verifies the active account before and after the full paginated read. The monitor checks a window from 24 hours ago through 28 days and five minutes ahead. It subtracts each offset from the occurrence’s UTC start. Point Events, repeating events, DST, and exclusions use the server’s calculated schedule.
2. The monitor checks at the next known due time or after five minutes, whichever comes first. It also checks on return to a visible tab, reconnect, clock correction, or settlement of a relevant Event write. A documented calculation-limit response can split the window into smaller ranges at least one day long. One refresh uses up to 100 occurrence requests and a 30-second deadline for its reads. On failure it discards incomplete data and retries with a delay from 30 seconds up to five minutes.
3. StudyDesk shows one reminder toast at a time. Three or more due reminders share a summary. Reminders more than one minute late are labeled missed. An individual toast updates its relative start time while visible and offers **Open Event**. The monitor records delivery only when the toast enters the viewport and clears its work on logout or session expiration.
4. The browser keeps delivery IDs per account for seven days. The ID combines the Event ID, UTC occurrence start, offset, and due time. Web Locks help tabs in the same browser deliver a reminder once. Browsers without Web Locks use the focused tab and check shared storage. If storage is unavailable, deduplication lasts for the active tab session. Auth changes made outside StudyDesk are detected on the next verified refresh.

Delivery requires an open, signed-in, visible StudyDesk tab and a reachable API. Reopening StudyDesk can recover missed reminders from the previous 24 hours. Calendar containers use the same occurrence API for their visible month.

`EventReminderManager` connects the authenticated layout to `startReminderMonitor()`. The monitor watches Event and mixed bulk deletion mutations, cancels outdated reads while a write is pending, and schedules a fresh occurrence check after settlement. The shared toast renderer acknowledges visible delivery before `createReminderLedger()` records it. See the [reminder component](../../frontend/src/components/events/EventReminderManager.jsx), [monitor](../../frontend/src/lib/reminderMonitor.js), and [browser ledger](../../frontend/src/lib/reminderLedger.js).
