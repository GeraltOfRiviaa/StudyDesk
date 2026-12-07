# StudyDesk Dashboard V1 progress

## CP1 — Database models and validation

### Overview

CP1 defines the container document, create and patch inputs, and public response. A container stores settings, three grid rectangles, and an optional single-view item reference. Item data lives in the Library collections. The existing `containers_owner_filter_tags` index supports owner-based access and tag cleanup.

### Files

| File | Responsibility |
|---|---|
| [backend/models/container.py](../backend/models/container.py) | Container configurations, responsive geometry, patch merging, and BSON and public representations |
| [backend/models/types.py](../backend/models/types.py) | Shared ObjectId, tag, UTC timestamp, and match validation types |
| [backend/models/event.py](../backend/models/event.py), [backend/core/search.py](../backend/core/search.py) | Use the shared types through existing Event and Library interfaces |
| [backend/tests/test_containers.py](../backend/tests/test_containers.py), [backend/tests/test_indexes.py](../backend/tests/test_indexes.py) | Model, BSON, public projection, and startup index regressions |
| [docs/database-schema.md](database-schema.md), [docs/Database Schema Validation.md](Database%20Schema%20Validation.md), [README.md](../README.md) | Current schema, application validation rules, and Dashboard status |

### Functions and execution flow

| Entry point | Caller and responsibility |
|---|---|
| [`ContainerCreate`](../backend/models/container.py#L112) | Validates the create fields that CP2 will receive. With tags and an omitted match, it defaults to `any`. |
| [`ContainerBase.validate_configuration()`](../backend/models/container.py#L84) | Shared validation for complete create, stored, and public models. Checks item/view compatibility, settings, and reference rules. |
| [`ResponsiveContainerLayout.validate_for_view(view)`](../backend/models/container.py#L51) | Checks each rectangle against its breakpoint's column count and the selected view's size limits. |
| [`ContainerUpdate.apply_to(stored)`](../backend/models/container.py#L155) | Merges supplied fields into a saved `ContainerDB`, preserves omitted breakpoints, and validates the merged result. |
| [`ContainerDB.to_mongo()`](../backend/models/container.py#L132) and [`ContainerPublic`](../backend/models/container.py#L119) | Convert model IDs to BSON for persistence and project saved documents or model instances to public string IDs without the owner ID. |

1. A create input supplies all three rectangles. The model checks each rectangle and the complete configuration. CP2 will use its full dump, including defaults, to construct the stored model.
2. An update input can supply a complete replacement rectangle for any breakpoint. `apply_to()` merges it with the saved settings and validates against the saved type and view. Omitted nullable values preserve the saved values. Explicit null clears a match or item reference where the view allows it.
3. `to_mongo()` returns a document with BSON references and UTC timestamps. `ContainerPublic.model_validate()` projects a document or model instance into the public shape.

### Configuration and errors

- The [database schema](database-schema.md#containers) records the filter defaults, 100-tag limit, and 8/4/2-column layout. Rectangle height is capped at 900 units, with a tighter 2 × 2 limit for single view. Rectangles must end at or before row 27,000.
- A null `filter_match` applies no tag restriction. The value `none` matches only untagged items. Table and catalog accept `sort=tags` in the model. The Library API currently has three sort fields, and the later integration will define tag ordering and cursor behavior.
- Invalid inputs raise Pydantic validation errors. The model's merge runs in memory and leaves the original document unchanged. CP2 is responsible for coordinating writes and validating conditions that require a database.

### Verification

- All 84 focused regressions passed on Windows with Python 3.14 and the pinned backend dependencies. They covered the 17 container model tests, Events, Library pagination, and indexes. The disposable MongoDB 8.3.7 regression confirmed the existing container index through fresh startup and restart.
- The full backend run found 221 tests. It passed 177, skipped 43 platform-gated tests, and hit one existing demo-reset test error. The test calls `clear_demo_data` without its required `client` argument. Both the call and signature are present in the baseline. The Python 3.12 Linux suite was unavailable in this environment.

### Remaining checkpoints

- CP2 covers authenticated CRUD, the 30-container limit, reference ownership and visibility, responsive layout persistence, and collision checks.
- CP3 covers Library and event occurrences integration, reference cleanup, and account and demo lifecycle checks. When tag deletion removes the last saved filter tag, it must clear `filter_match` to null. When tags remain, it preserves the matching mode.
- CP4–CP11 cover the Dashboard UI, editing, the four views, responsive polish, accessibility, and final integration verification.
