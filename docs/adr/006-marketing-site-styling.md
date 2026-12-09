# ADR 006: Styling the marketing site with CSS Modules and design tokens

- Status: Accepted
- Date: 2026-12-09
- Decided by: Maritha Miracle, CTO

## Context

The design pack (`docs/design/stickhire-design/`) defines the marketing site's colours, type and layout as CSS variables in `tokens.css`, and a note shape whose geometry is computed from its peel size. It asks for the pages to be rebuilt as components, with no raw hex values in components. The staff and candidate app already uses one plain global stylesheet.

## Decision

- **CSS Modules, one per component** (`src/marketing/components/*.module.css`), using only the token variables. Class names are scoped to their component, so the marketing styles cannot leak into the app, or the reverse.
- **`src/marketing/tokens.css`** is the design pack's file with three colours added that the design source uses but the token file did not list (photo panel text, footer small print, navy as RGB for the gradient), and the font variables pointed at next/font. Every change is marked in the file.
- **The note's peel geometry is computed in `Note.tsx`** (it depends on the peel size) and set as an inline clip-path. Everything else about the note is in its CSS module. A unit test checks the curve against the design source's values.
- **A separate root layout.** The marketing pages live in the `(marketing)` route group with their own root layout, fonts and base styles. The app moved into an `(app)` route group with its existing layout. URLs did not change. Going between the two is a full page load, so neither sees the other's stylesheet.
- **Fonts through next/font**, downloaded at build time and served from our own domain.

## Options rejected

1. **Tailwind.** Popular, but it would mean translating every token into a config, adding a build dependency, and writing the design in a second vocabulary. CSS Modules use the token names directly.
2. **A CSS-in-JS library.** Adds runtime cost and does not suit server components.
3. **Copying the design source's inline styles.** The design pack rules this out: it repeats every value and cannot respond to screen size or reduced motion.
