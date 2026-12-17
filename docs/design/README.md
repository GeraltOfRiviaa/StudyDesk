# Design references

These assets document the original database design and interface proposals. See the [database schema](../database-schema.md) for the current model notes and [screenshots](../screenshots/README.md) for working-application captures.

- [Original database design](database-schema.png)
- [Project diagrams](diagrams.png)
- [Draft MongoDB schema validators](draft-database-validators.md)
- [Dashboard designs](dashboard/)
- [Event editor design](events/)
- [Form designs](forms/)
- [Single view design](view/)
- [Early user flows and wireframes](../progress/early-development.md)

## Buttons over content

Use `variant="overlay"` for neutral floating controls and `variant="overlay-primary"` when the action needs primary emphasis. The shared `buttonVariants` function uses opaque theme colors for the background and hover states. Disabled overlay buttons use muted text and keep their solid surface. Regular buttons keep their existing backgrounds and disabled opacity. [Button variants](../../frontend/src/components/ui/button-variants.js)

The Dashboard dock, controls over Single tiles, image preview toolbar, and floating dialog close buttons use these variants. The Single-tile trash button uses `variant="overlay-destructive"` for its red icon and solid background. A File's **Open preview** button is a regular control. The overlay toolbar appears inside the fullscreen preview.

Verification passed for 17 targeted tests and six Chromium scenarios. The browser checks measured the dock buttons in both themes and the image controls at rest and on hover, including a disabled zoom button. ESLint and the production build passed. Vite reported its existing chunk-size warning.

The Single-tile trash button passed opacity checks at rest and on hover on both compact and expanded tiles in light and dark themes. The removal regression also passed.

For manual review, scroll a tile under the Dashboard dock on mobile and desktop in both themes. Hover the dock and Single-tile buttons, then open a fullscreen image and check the zoom buttons in enabled and disabled states.

## Historical mockups

> [!NOTE]
> These mockups were designed by hand using [shadcn/create Figma community kit](https://www.figma.com/community/file/1342715840824755935/shadcn-ui-components-with-variables-tailwind-classes-updated-september-2026).

<img width="597" height="1280" alt="TabletFinishedTest" src="https://github.com/user-attachments/assets/65bdbba9-f4f6-4eda-9e43-f5a9d2ead8e9" />
<img width="798" height="1284" alt="TableTest" src="https://github.com/user-attachments/assets/544a262d-23ec-484f-8150-d1131d15578e" />
<img width="1799" height="1279" alt="PCDashboard" src="https://github.com/user-attachments/assets/3e4881d8-327f-4fcf-afe2-f5a76f9f30f4" />
<img width="596" height="1284" alt="MobileWidgetTypes" src="https://github.com/user-attachments/assets/eba6fc33-89ad-433d-ab66-507833f86340" />
<img width="366" height="1281" alt="MobileDashboard" src="https://github.com/user-attachments/assets/45e8a303-4d0c-47d8-8336-3fbe3252c54b" />
<img width="588" height="1284" alt="CreatingContainer" src="https://github.com/user-attachments/assets/a67ea237-2cb8-4a6a-9998-b4185db83a2e" />

## Historical database diagram attachment

<img width="3408" height="4848" alt="Database" src="https://github.com/user-attachments/assets/db802f8e-6700-4cad-b530-e2a698e90615" />
