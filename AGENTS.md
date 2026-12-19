# StudyDesk — Agent instructions

## Project purpose
StudyDesk is a modular student workspace. The Library browses all items owned by the authenticated user. The Dashboard is a separate, configurable view of items through containers. Notes, files, events and forms are independent item types; tags categorize items and links connect them bidirectionally.

## Working rules
- Inspect the current repository before editing. Existing code and API contracts are the source of truth; these instructions describe intended architecture, not proof that every feature is implemented.
- Keep changes focused on the requested task. Avoid unrelated refactors, new dependencies and speculative abstractions.
- Prefer simple, readable code suitable for a student developer. Explain non-obvious decisions and tradeoffs.
- Preserve existing behavior and naming conventions. Ask before changing public API contracts, database schemas or authentication behavior.
- Do not commit, push, merge, delete user data or run seed scripts against an existing database without explicit permission.
- Never expose secrets or commit environment files containing credentials.

## Stack and development
- Frontend: React, Vite, Tailwind CSS, shadcn/ui, React Router and TanStack Query.
- Backend: FastAPI, Pydantic and asynchronous PyMongo.
- Database: MongoDB.
- Development uses Docker Compose Watch. Consult the README, Compose files, package.json and requirements.txt for actual commands and dependencies. Do not assume host paths match container paths.

## Frontend architecture
Follow the existing directory structure; typical responsibilities are:
- `api/`: authenticated HTTP client and feature-specific API functions.
- `hooks/`: reusable stateful logic, queries and mutations.
- `context/`: authentication and shared item modal state.
- `components/`: UI components grouped by feature; `components/ui/` contains shadcn primitives.
- `lib/`: shared configuration and utilities, including the QueryClient.
- Prefer existing shadcn components rather than implementing custom equivalents. Preserve the existing theme, responsive layout and accessibility.
- Keep UI components focused on rendering and interaction. Extract reusable data and mutation logic into hooks; do not over-split trivial components.
- Follow React's Rules of Hooks. Do not mutate state objects or Sets in place.

## Localization
- Provide English and Czech translations for every new or changed user-facing message, including errors and accessibility labels. Keep stable translation keys in the corresponding frontend feature namespace.
- Pass dynamic values as named interpolation parameters and use locale-aware plural forms. Keep user-created content and internal identifiers in their original form.
- Update the localization key coverage test when introducing conventions that affect both languages. Keep programmer comments, backend logs and technical documentation in English.

## Frontend data and state
- Use the existing API client with cookie credentials; do not introduce a second authentication mechanism.
- Use TanStack Query for server state and `useMutation` for new server mutations.
- Scope user-specific query keys to the authenticated user. Include filters and sorting in Library query keys.
- Invalidate relevant cached data after mutations, including Library results, item details, links and tag usage when affected. Inspect actual query keys and modal refresh mechanisms before implementing invalidation.
- Clear user-specific query data on logout. Pass cancellation signals to fetches where supported.
- Keep Library filters and sorting in URL search parameters; debounce title searching. Use cursor-based infinite queries, not offset pagination, for the Library.
- Preserve selection by both item type and ID. Use a Set for selection keys and create a new Set when changing state.
- Reuse the shared item modal context and renderer for opening items. Avoid duplicating modal management in rows.
- Handle loading, empty results, errors, pending mutations and duplicate submissions. Use existing toast conventions.

## Backend architecture
- `main.py`: application setup, middleware, router registration and existing application-level endpoints.
- `routers/`: HTTP endpoints, authentication dependencies and request/response handling.
- `models/`: Pydantic schemas and shared types.
- `core/`: reusable logic (search, collections, tags, links, bulk operations, security and rate limiting).
- `database.py`: shared asynchronous MongoDB connection.
- `seed.py`: development mock data; do not execute automatically.
- Keep reusable business logic in `core/`, not duplicated across routers. Core modules should not import routers.
- Reuse existing Pydantic types, validation and authentication dependencies. Use asynchronous database operations.

## Data model and security
- Item types are singular (`note`, `file`, `event`, `form`); collection names are plural (`notes`, `files`, `events`, `forms`). Tags are separate from linkable Library items.
- Reuse the centralized collection mapping in `core/collections.py` where present. Never accept arbitrary collection names from clients.
- Scope every user-owned read, update and delete to the authenticated user's ID. Validate ownership and existence of referenced items and tags.
- Use BSON ObjectId values in MongoDB queries and references; expose IDs using the existing API schema conventions.
- Preserve timezone-aware UTC timestamps. Update `updated_at` consistently when modifying items.
- Tags are user-owned references, not embedded tag objects. Respect existing tag limits and prevent duplicates.
- Links are bidirectional and stored separately. Match both endpoints by type and ID, prevent self-links and duplicate connections, and clean up associated links when deleting items.
- Prefer batch fetching and bulk database operations over per-item database queries. Preserve response contracts and ownership checks when optimizing.
- Do not claim multi-document operations are atomic unless transactions or equivalent guarantees are actually implemented.

## Library behavior
- The Library is a global browser, not a Dashboard container. Keep individual collection endpoints available for other features.
- Default view: all supported item types, sorted by `updated_at` descending, 30 items per page.
- Preserve lightweight table item responses and deterministic cursor sorting, including tie-breakers. Do not add unsupported sort fields.
- Empty type selection represents all types; selecting an empty collection alongside populated ones should not cause an error.
- Keep rows and actions generic across item types where practical. Do not implement future item types merely to satisfy an unrelated task.

## Bulk actions
- Delete: remove selected items using existing deletion behavior and associated link cleanup.
- Set tags: add tags to existing arrays without replacing them or introducing duplicates.
- Unlink tags: clear selected items' tag arrays without deleting tag documents.
- Remove links: delete all links involving selected items, without deleting either linked item.
- Existing intended endpoints: `POST /bulk/tags/add`, `POST /bulk/tags/remove`, `POST /bulk/links/remove`. Verify current schemas before calling them.
- Requests use selected `{type, id}` objects; adding tags also includes tag IDs. Respect backend batch limits (currently intended to be 100 items per request).
- Keep unsupported item actions unavailable in tag browsing mode. Confirm destructive actions and preserve existing bulk deletion behavior.
- If a multi-request operation partially succeeds, report that accurately and refresh affected data.

## Verification and handoff
- Inspect available scripts and run relevant lint, build and tests after changes when possible.
- For API changes, verify valid requests, invalid IDs, ownership isolation, empty results and relevant edge cases. For pagination, check tied sort values and mixed item types.
- For frontend changes, check existing search, filters, sorting, selection, modals, mutation feedback and cache refresh behavior as relevant.
- Do not claim tests passed if they were not run. Report environmental blockers and remaining risks.
- Finish with a concise summary, changed files, verification results and any assumptions or follow-up work. Explain significant implementation decisions so the maintainer can learn from the changes.

## Implementation Explanations and Code Walkthroughs

After completing any implementation, bug fix or refactoring task, provide a code walkthrough in addition to the summary of changes and verification results.

The developer wants to understand how the implementation works, not just what was changed.

### Explanation requirements

- Start at the main entry point of the implemented functionality, such as the component where the user interacts with the feature.
- Follow the actual execution flow in chronological order.
- Explain which function is called, what arguments it receives and what it does.
- When execution moves to another file, explain why it moves there and which function is called.
- Explain how data and state are passed between components, hooks, API functions and backend endpoints.
- Follow the response back through the application and explain how the UI updates.
- Explain relevant error handling, cache invalidation and state changes.
- Reference actual filenames, function names and line numbers using clickable file references whenever possible.
- Explain unfamiliar or important programming concepts in simple terms when they are relevant to the implementation.

### Explanation style

- Keep explanations short, simple and precise.
- Use numbered sections following the execution flow.
- Group explanations by responsibility rather than listing files in arbitrary order.
- Use small code snippets only when they help explain important logic.
- Avoid explaining unrelated code or basic syntax unnecessarily.
- Do not merely list modified files or describe their responsibilities independently. Explain how they connect.
- Provide enough information for the developer to independently explain, maintain and extend the implementation.

### Example execution flow

For a frontend bulk action, start at `BulkActionsButton.jsx`:

1. Explain what happens when the user clicks the action.
2. Follow the function that opens the confirmation dialog.
3. Explain what happens when the user confirms.
4. Follow the mutation hook and its mutation function.
5. Follow the API request to the backend router and core function.
6. Explain what changes in the database.
7. Follow the response back to the frontend, including notifications, cache invalidation and dialog behaviour.

Adapt this approach to the actual task. For backend-only changes, start at the relevant endpoint or calling function. For refactoring tasks, explain how the affected execution flow works after the changes.

Always base the walkthrough on the actual implemented code, not the original plan or assumptions.

## Database Schema

Before implementing or modifying database-related functionality, consult:

- `docs/database-schema.md` — Database collections, fields, relationships and implementation guidelines.
- `docs/design/database-schema.png` — Original visual database design.

The schema describes both implemented and planned functionality. Always inspect the current backend models and collection mappings before making changes.

Preserve the documented relationships, ownership rules and deletion dependencies. If implementation requires a deviation from the database design, explain why before introducing it.

Keep the database documentation synchronized with intentional schema changes.

## Code Comments and Programmer Notes

The developer wants to understand, maintain and extend the implemented code independently. Therefore, add explanatory programmer comments to complicated or non-obvious logic.

### When to add comments

Add comments when implementing or modifying:

- Complex conditions and validation logic.
- MongoDB queries, aggregation pipelines and operators.
- Data transformations and grouping operations.
- React hooks and complicated state management.
- Asynchronous operations and execution order.
- Authentication and ownership checks.
- Pagination, cursor generation and filtering.
- Cache management and invalidation.
- Error handling and partial failure recovery.
- Workarounds, edge cases and intentional architectural decisions.

### How to write comments

- Write comments in English.
- Keep them short, simple and precise.
- Place comments directly above the relevant line or block of code.
- Explain what complicated logic does and why it is necessary.
- Explain unfamiliar operators, methods or patterns when their purpose is not immediately obvious.
- Break larger functions into logical sections using short comments where appropriate.
- Assume the developer understands basic programming but may not be familiar with advanced language features, library methods or architectural patterns.

### What to avoid

- Commenting every line of code.
- Explaining obvious assignments, imports or basic syntax.
- Repeating exactly what the code already says.
- Writing unnecessarily long explanations inside source files.
- Leaving outdated or misleading comments after refactoring.
- Changing unrelated code solely to add comments.

### General rule

If a section of code would likely require an explanation during the implementation walkthrough, consider adding a short programmer comment directly to that section.

Apply these guidelines to both frontend and backend code. When refactoring existing functions, improve their comments where necessary and preserve useful existing programmer notes.

The goal is to make the code understandable without requiring the developer to repeatedly consult external documentation or ask for explanations.

## Implementation Documentation

Maintain technical documentation for every significant feature in the `docs/` directory throughout its implementation.

### Documentation lifecycle

- Before starting the first checkpoint, create a dedicated Markdown documentation file for the feature or reuse its existing documentation.
- After completing each checkpoint, update the documentation with the implemented functionality, architectural decisions, relevant files, functions and verification results.
- Update existing information when later checkpoints modify previously implemented functionality.
- Keep documentation synchronized with the actual implementation.
- Do not create a separate documentation file for every checkpoint.

### Required content

- **Overview:** Purpose, functionality and limitations of the feature.
- **Architecture:** How the database, backend API and frontend interact.
- **Files:** Relevant file paths and their responsibilities.
- **Functions and classes:** Important functions, their parameters, return values, responsibilities and callers.
- **Execution flow:** How data travels between components, hooks, API functions, backend endpoints and the database, including how responses return to the frontend.
- **Database:** Collections, fields, relationships and database operations.
- **API:** Relevant endpoints, request parameters, response structures and validation.
- **Configuration:** Settings, default values and resource limits.
- **Error handling:** Validation, failure handling, concurrency and recovery mechanisms.
- **Verification:** Actual test results, known limitations and deferred functionality.

Include only sections relevant to the implemented feature.

### Documentation rules

- Write documentation in English using Markdown.
- Reference actual repository-relative file paths and function names.
- Explain how files and functions interact rather than describing them independently.
- Base documentation on the actual implemented code, not the original plan.
- Keep explanations simple, precise and understandable for a student developer.
- Use tables for file, function and endpoint references where appropriate.
- Use numbered steps to describe execution and data flows.
- Avoid duplication, outdated information and unnecessary explanations.
- Clearly distinguish implemented, planned and deferred functionality.

### Final documentation checkpoint

After completing the final implementation and verification checkpoint:

- Review the entire feature documentation against the final implementation.
- Combine checkpoint-specific documentation into one coherent technical reference organized by functionality rather than implementation chronology.
- Remove duplicated, outdated and superseded information.
- Verify file paths, function names, API contracts and database descriptions.
- Document final verification results, known limitations and remaining work.
- Ensure all relevant execution flows and interactions between application layers are explained.
- Update related existing documentation if the feature changed shared functionality.

The feature is not considered complete until its documentation has been finalized.

The final documentation must allow the developer to independently understand, explain, maintain and extend the implemented feature.

## Testing and Verification

Do not run the entire test suite after every implementation, bug fix, or checkpoint. Use targeted testing to reduce execution time and token consumption without compromising code quality.

- Run only tests directly related to the modified functionality and its affected dependencies.
- Add or update tests when introducing new functionality or fixing bugs.
- Run relevant integration tests when modifying shared components, API contracts, database operations, or authentication.
- Run browser tests only when changes affect UI behaviour, user interactions, or responsive layouts.
- Run lint and build checks when relevant to the modified code.
- Do not repeatedly run previously passing tests unless subsequent changes could affect them.
- Expand testing when a failure indicates a potential regression outside the modified functionality.

Run the complete regression suite only when:
- Completing the final verification checkpoint of a feature.
- Making architectural changes with application-wide consequences.
- Explicitly requested by the user.

Always document which tests were executed, their results, and any relevant tests that could not be executed. Never claim that the entire application has been verified when only targeted tests were run.

During planning, avoid executing tests unless necessary to investigate or reproduce a specific issue.

## Visual Verification

All subjective visual verification and design approval are delegated to the developer.

- Follow the provided design references and written requirements during implementation.
- Do not spend excessive time taking screenshots, repeatedly comparing designs, or making speculative visual adjustments.
- Automated browser tests should focus on functional behaviour, accessibility, interactions, and measurable layout issues such as overflow, clipping, and overlapping controls.
- Do not modify a working design based solely on subjective visual preferences without developer approval.
- After implementing visual changes, provide a short checklist of what the developer should manually inspect, including relevant screen sizes, themes, and UI states.
- Clearly distinguish automated verification from pending manual visual approval.
- Treat visual feedback from the developer as authoritative.

Do not claim that a design visually matches its reference until the developer has confirmed it.

## Reuse existing code

Before adding a component, function, hook, type, or utility, search the codebase for something that already serves the same purpose. Check how it’s used and which behavior existing callers rely on.

Reuse existing code when it fits. Extend it when a small, backward-compatible change serves both the existing and new use cases. Create something new only when there’s no suitable match or when reusing existing code would require unrelated changes, special cases, or extra configuration that makes the code harder to understand.

Avoid extracting a shared abstraction until the call sites have a clear, common purpose.