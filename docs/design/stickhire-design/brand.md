# StickHire brand rules

Source of truth for colours and type: `tokens.css`. Source of truth for the note shape: `src-reference/Note.tsx` and `assets/svg/`.
Visual reference: the design source files in `reference/design-source/` (open in a browser to see them; images will not load locally).

## The idea
A sticky note. "Stick" = a hire that sticks. The logo is the whole name written on a yellow note with a lifted corner.

## Logo
- **Primary:** "StickHire" on a yellow note, tilted -2 degrees. "Stick" is Plus Jakarta Sans 800, "Hire" is 600, letter-spacing -0.03em, navy text.
- **Compact form (favicon/avatar):** the blank note (`assets/svg/note-blank.svg`) for now. A designer should produce the final "S on a note" favicon later.
- On navy backgrounds the yellow note stays yellow. Never recolour the note, stretch it or add shadows to the whole logo.
- Minimum clear space: one peel-width (0.5em) on every side.
- The logo is built with browser text, so a designer should outline the final letters before print or app-store use.

## The note (used as a motif)
Three signatures, in order of importance:
1. **A large curved peel** on the bottom-right corner, about half an em, drawn as a curve not a straight diagonal.
2. **Sticky-note yellow** (`--note-yellow`), not orange.
3. **Soft corners** (0.12em radius), except the peeled corner.
Uses: highlight behind a key phrase in a headline, step number tags, floating notes over photos, list bullets, colour blocks. One lead note per view; sky and mint notes are supporting only. Never stretch or squash a note.
Colours of notes: yellow (lead), sky, mint, navy. Each has its own peel colour in `tokens.css`.

## Type
- Headlines, card titles, the logo: `--font-display`, weight 800, tracking about -0.035em to -0.045em, line-height 1.02 to 1.1.
- Everything else: Inter 400/500/600/700.
- Sizes (desktop): H1 84px (home) / 72px / 68px (inner pages); H2 54px in photo panels, 48px and 44px elsewhere; card titles 24 to 26px; body 16 to 19px; lead paragraphs 19 to 21px; small labels 13px uppercase, letter-spacing 0.08em, colour `--eyebrow`.
- Scale headlines down on small screens (about 44px H1 at 390px wide) but keep the proportions.
- Load fonts with `next/font` so they are served from our own domain and not fetched from Google at runtime.

## Colour use
- Page is white. Section and card backgrounds `--mist`. Footer and one CTA block are navy. One CTA block is yellow.
- Primary button: navy pill, white text. Button on navy or in a yellow block: yellow pill or navy pill as in the designs. Hover darkens or lightens slightly.
- Amber text (`--eyebrow`) only for small uppercase labels on white.

## Motion
- The floating notes on Home and Contact "stick on" once on load: they drop from -40px, rotate from -14deg, settle with a small overshoot, 0.7s, staggered by 0.25s.
- Cards lift 4px on hover (0.25s).
- Nothing else loops. Respect `prefers-reduced-motion`: switch all of the above off.
- Animation reference: `reference/design-source/Logo5.dc.html` (live demos of drop, peel, wobble, hover).

## Photos
Four Unsplash photos in `assets/photos/` (see `assets/photos/CREDITS.md`). They are stock. Never present the people as StickHire customers, staff or users. Every photo needs useful alt text (provided in `site-spec.md`). Use `next/image`.
