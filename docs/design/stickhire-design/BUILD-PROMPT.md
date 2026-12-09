# Kickoff prompt: build instructions for the marketing site

Read `docs/design/README` files in this order: `brand.md`, `site-spec.md`, `tokens.css`, `src-reference/Note.tsx`, `assets/photos/CREDITS.md`.
Open the files in `reference/design-source/` in a browser to see the target design (images will not load locally; use `assets/photos/`).

Build the StickHire marketing site (Home, How it works, Contact) in this repo with Next.js App Router and TypeScript, following our ADRs.
Rules:
1. Do not copy the inline-styled HTML. Rebuild it as components: Note, Logo, Header, Footer, SectionEyebrow, Button, StepCard, FaqItem, PhotoPanel.
2. Put `tokens.css` in the global styles and use the variable names. No raw hex values in components.
3. Use the copy in `site-spec.md` exactly. Add no claims, statistics, testimonials, prices, forms or tracking.
4. Use next/font for Plus Jakarta Sans and Inter, and next/image for photos.
5. Build in this order and stop after each step so I can check it: (a) tokens, fonts and the Note and Logo components on a test page; (b) Header, Footer and Button; (c) Home, section by section; (d) How it works; (e) Contact.
6. After each step, compare with the design at 1280, 768 and 390 px wide and tell me what differs.
7. Record two decisions as ADRs: styling approach (CSS Modules with the token variables is my suggestion) and the marketing-site hosting question (deferred; see below).
8. Hosting is not decided. Run locally only. Do not deploy.
