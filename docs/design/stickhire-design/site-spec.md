# StickHire website spec (marketing site)

Three pages: `/` (Home), `/how-it-works`, `/contact`. Static pages, Next.js App Router, TypeScript. No database, no forms, no tracking, no cookies.
Visual reference for each page: `reference/design-source/Main.dc.html` (Home), `HowItWorks.dc.html`, `Contact.dc.html`. Open in a browser. Rebuild as components; do not copy the inline styles.

## Hard rules (the "claims policy")
StickHire is in development and not yet available. The site must stay honest.
- Use the wording below exactly. Do not add statistics, customer counts, testimonials, "trusted by" logos, awards, prices, plans, free-trial or sign-up buttons.
- The only way to contact us is `mailto:hello@stickhire.com` (placeholder address, confirm before launch). No contact form.
- No detail about how candidates are scored, and no competitor names.
- Photos are stock. Never imply the people are customers or staff.
- Privacy points are worded as "how we are building it", never as guarantees.

## Shared pieces
**Header** (max width 1200, padding 22px 32px): logo (links to `/`), then links How it works (`/how-it-works`), Questions (`/#faq`), Contact (`/contact`), then an outlined pill "In development", then navy pill button "Talk to us" (`/contact`). Wraps on narrow screens; below about 720px collapse the links into an accessible menu button.
**Footer** (navy, 96px top margin): logo large (44px), tagline "Assessments that show how candidates really work, and a check on whether the hire stuck."; columns: Product (How it works, Questions), Get in touch (Talk to us, hello@stickhire.com), Company (In development, UK); bottom row: "StickHire is in development and is not yet available to the public. Photos from Unsplash." and "Privacy notice: coming soon" (plain text, not a link, until the notice exists).
**Container:** max-width 1200px, 32px side padding. Sections separated by 96px.
**Buttons:** pill, 16px 28px, 17px bold. Primary navy; "yellow" variant for use on navy.
**Eyebrow:** small uppercase label above section headings.

## Home `/`
Page title: "StickHire: Hires that stick." Description: "Assessments that show how candidates really work, and a check on whether the hire stuck. In development for boutique UK tech recruitment agencies."

1. **Hero** (two columns, stacks under about 900px)
   - Eyebrow: "For boutique UK tech recruitment agencies"
   - H1: "Hires that [stick.]" where "stick." is on a yellow note, tilted -3deg.
   - Lead: "StickHire shows how a candidate really works on a practical task, then checks whether the hire lasted, so every assessment becomes more trustworthy."
   - Buttons: primary "Talk to us" (`/contact`); text link "See how it works" (`/how-it-works`).
   - Small line: "In development. Not yet open to the public."
   - Right: `desk.jpg`, 4:5, radius 40, focus to the right. Alt: "A recruiter taking notes at a laptop in an office with sticky notes on the wall". Two floating notes that stick on: yellow, bottom-left, overhanging the photo edge, text "Did the hire stick?" (two lines), tilt -5deg; sky, top-right, text "Review the work, not just the answer", tilt 4deg, 0.25s later.
2. **Photo panel 1** (rounded 36, min-height 440, photo background with a navy gradient from left, 95% to 15%)
   - Photo `handshake.jpg`. Alt: "A recruiter shaking hands with a candidate across an interview table".
   - H2 (white, 54px): "See [how they work,] not just what they hand in." (the bracket is a yellow note)
   - Text: "Candidates complete a short practical task. You see how the work unfolded, so a polished answer is no longer the whole story."
   - Link: "See how it works" with arrow.
3. **Photo panel 2**: photo `code.jpg`, crop high (object-position center 25%). Alt: "A laptop screen showing a terminal window".
   - H2: "Then find out if the hire [stuck.]"
   - Text: "Record whether each placement lasted through the rebate window, and let those outcomes show which assessment signals are worth trusting."
4. **Steps** ("How it works" eyebrow; H2 "One loop, four steps."): four cards in an auto-fit grid (min 250px). Card: mist background, radius 28, padding 32; a numbered note (1 yellow, 2 sky, 3 mint, 4 navy); title; text; "Learn more" arrow. Whole card links to `/how-it-works`, lifts on hover.
   1. "Send a link": "The agency sends the candidate a private link to a short practical task. No account to create."
   2. "Review the work": "The recruiter sees how the work unfolded, not only the final answer, and decides what it tells them."
   3. "Record the outcome": "Later, the agency records whether the hire lasted through the rebate window."
   4. "Learn what to trust": "Outcomes are compared with earlier assessments, so the signals worth trusting become clearer."
5. **How we are building it** (photo left, text right): `team.jpg` 4:3, radius 36, alt "Three colleagues laughing around a table with laptops". Eyebrow "How we are building it". H2 "Careful with people's data, by design." Four bullets, each with a small note as the bullet:
   - "Candidates open a private link. No account, and no email address stored."
   - "Raw activity data is kept for a limited time, then deleted."
   - "Each agency's data is kept separate from every other agency's."
   - "The recruiter decides. StickHire shows evidence, not verdicts."
6. **FAQ** (`id="faq"`; eyebrow "Questions", H2 "Straight answers."): accordion, one open at a time, first open by default. Each question is a real `<button>` with `aria-expanded`; yellow circle shows + or minus. Items:
   - "Can I use StickHire today?": "Not yet. StickHire is in development. We are speaking to boutique UK tech recruitment agencies about how they assess candidates, and we would like to hear from you."
   - "Who is it for?": "Small and specialist UK agencies that place software and technology candidates, where one bad placement is costly."
   - "Do candidates need an account?": "That is not how we are designing it. A candidate opens a private link from the agency and completes the task."
   - "Does StickHire decide who to hire?": "No. It shows how the work unfolded. The recruiter makes the call."
   - "How do I get in touch?": "Email hello@stickhire.com, or use the Talk to us button. We would like to hear how you assess candidates today."
7. **CTA block** (navy, radius 40): H2 "Run a tech recruitment agency?" Text "We are still building and want to hear how you assess candidates today. A short conversation is all we ask." Yellow button "Talk to us" (`/contact`).

## How it works `/how-it-works`
Title "StickHire: How it works". Description "One loop that gets smarter: a short practical task, a clear review, an outcome check and what to trust."
- **Hero:** eyebrow "How it works"; H1 "One loop that gets [smarter.]"; lead "Most assessment tools stop at the test. StickHire carries on to what matters: whether the person you placed was still in the job when the rebate window closed."
- **Four alternating rows** (text and photo, flipping sides; stack on narrow screens). Each row: numbered note, H2, paragraph, 4:3 photo radius 36.
  1. yellow, "Send a private link": "The agency sends the candidate a link to a short practical task. There is no account to create and no software to install. The link is single-use and expires." Photo `handshake.jpg`, alt "A recruiter greeting a candidate".
  2. sky, "Review how the work unfolded": "The recruiter sees more than the final answer: how the candidate approached the task, in a clear summary built for a busy agency. It is evidence to weigh, never a verdict." Photo `desk.jpg`, alt "A person working through a task with a notebook and laptop".
  3. mint, "Record the outcome": "Weeks later the agency records a simple fact: did the hire last through the rebate window? That one answer is the most valuable data in recruitment, and it is rarely captured." Photo `team.jpg`, alt "Colleagues talking around a table".
  4. navy, "Learn what to trust": "As outcomes build up, StickHire compares them with the earlier assessments, so each agency can see which signals really went with hires that lasted." Photo `code.jpg`, alt "A laptop screen".
- **CTA block** (yellow, radius 40): H2 "Want to shape it with us?" Text "StickHire is in development. Agencies who talk to us now help decide what gets built." Navy button "Talk to us".

## Contact `/contact`
Title "StickHire: Contact". Description "Talk to us about how you assess candidates. StickHire is in development for boutique UK tech recruitment agencies."
- **Hero:** eyebrow "Contact"; H1 "Let's talk about how you [assess.]"; lead "If you run or work in a tech recruitment agency, we would like a short conversation about how you assess candidates today."; navy button "Email hello@stickhire.com" (`mailto:`); small text "StickHire is in development. We are not selling anything yet." Right: `team.jpg` square, radius 40, alt "Colleagues laughing together around a table with laptops"; floating yellow note "Tell us what you do today." (two lines, tilt -4deg).
- **"What we would like to hear"** (eyebrow), H2 "Three things.": three colour blocks (radius 28): yellow "How you assess candidates today" / "Take-home tasks, live calls, tests, or something else."; sky "Where a hire went wrong" / "What you wish you had seen before the offer."; mint "What you would want to see" / "The evidence that would help you trust a candidate."

## Responsive behaviour
Design width 1280. Support 360 to 1920. Two-column rows stack; grids use auto-fit; hero H1 scales down; floating notes stay inside the viewport (no horizontal scroll); header collapses under about 720px.

## Accessibility
- Real `<a>` and `<button>` elements. Visible focus ring (3px navy, 3px offset).
- Text contrast 4.5:1 or better (the palette passes as defined; do not lighten the greys).
- One H1 per page, headings in order. Decorative notes `aria-hidden`.
- Motion off under `prefers-reduced-motion`.
- Skip link to main content.

## Definition of done
- [ ] Matches the design at 1280, 768 and 390 px wide.
- [ ] All copy matches this file exactly.
- [ ] No claims, numbers or forms beyond this file.
- [ ] Lighthouse accessibility 95+, no console errors.
- [ ] Images via next/image with alt text; fonts via next/font.
- [ ] `<title>` and meta description per page; favicon set.
- [ ] No third-party scripts or cookies.
