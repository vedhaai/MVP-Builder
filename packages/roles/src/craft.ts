/**
 * The design craft guide: concrete recipes the designer and the coder follow so the result looks
 * designed, not templated. Written to .claude/skills/mvpb/design-craft.md by `mvpb init`.
 * No backticks or dollar-brace in the text below (it lives in a template literal).
 */
export const DESIGN_CRAFT = `# Design craft guide

Principles say what good looks like. This guide says how to get there. Use it with design-inspiration.md (what the reference designs teach) and the frontend-design skill if it is installed. Where the user's brief or reference designs pin a direction, follow that; this guide fills in everything they leave open.

## 1. The order of work

1. Pick the direction from the product's subject (palette family, shape language, type mood). Write it down in design-system.md before touching code.
2. Tokens first: colors (light and dark), type, spacing, radius, shadow. Nothing else is styled until the tokens are right.
3. Build the style guide route (/styleguide) from the tokens and components, check it in both themes and on a phone, then build the pages from those components.
4. Look at it: run the screenshot script, open the PNGs, score them with the rubric in section 9, fix, repeat. Two passes at least. A page nobody looked at is not done.

## 2. Color

Choose one dominant hue family, one optional second hue used rarely, and neutrals. The accent marks things that can be acted on or that carry status; it is never decoration everywhere.

Contrast rules (WCAG AA, checked by the axe tests in both themes):
- Body text 4.5:1 or better; large text (24px, or 19px bold) and UI borders and focus rings 3:1.
- A bright accent fill (orange, yellow, teal, green, sky, rose) takes DARK ink text. A deep accent fill (indigo, blue, purple, deep teal or green) takes WHITE text. Never white on orange, yellow or light green.
- Text and links in the accent color use the darker 700 step on light backgrounds and the lighter 300 step on dark ones. The raw bright accent is for fills only.
- Muted text is a real grey that passes, not a lighter tint of the text color. Disabled is the only exception.

Starting palettes by kind of product. Adapt them; do not paste one unchanged. Neutrals: light bg #f7f7f9 with surface #efeff1 and cards #ffffff, ink #181820, muted #5e5a57; dark bg #181820 with surface #20202b, cards #292936, text #efeff1, muted #aaa5a1.

| Product | Light: fill / text on fill / link | Dark: fill / text on fill / link | Second hue (rare) |
|---|---|---|---|
| Food, restaurants, delivery | #f97316 / ink / #c2410c | #fb923c / ink / #fdba74 | #facc15 |
| Finance, business, security | #0f766e / white / #0f766e | #2dd4bf / ink / #5eead4 | #f59e0b |
| Health, wellness, habits | #15803d / white / #15803d | #4ade80 / ink / #86efac | #38bdf8 |
| Productivity, planners, tools | #4f46e5 / white / #4338ca | #818cf8 / ink / #a5b4fc | #22c55e |
| Shopping, commerce | #2563eb / white / #1d4ed8 | #60a5fa / ink / #93c5fd | #fb7185 (coral) |
| Education, kids, creative | #7e22ce / white / #7e22ce | #c084fc / ink / #d8b4fe | #facc15 |
| Social, media, events | gradient #eb741d to #f54b30 / ink / #b8470a | same gradient / ink / #f59a55 | none |
| Travel, outdoors | #0369a1 / white / #0369a1 | #38bdf8 / ink / #7dd3fc | #fb923c |

A gradient accent runs between two neighbouring hues (orange to red-orange, indigo to purple, teal to green). Use it for the primary button, one hero shape and the active state, nowhere else.

## 3. Typography

Type carries the personality. Use two families at most: one display face for headlines and big numbers, one quiet face for everything else (or a single family in two weights).

Pairings (load from Google Fonts; names are exact):
- Wide, confident (shopping, tech): Unbounded 700 for headlines + Inter 400/500/600.
- Warm, friendly (food, wellness, social): Bricolage Grotesque 700 or Outfit 700 + DM Sans 400/500/700.
- Editorial, calm (finance, writing, education): Fraunces 600 or DM Serif Display + Inter or Source Serif 4 for long text.
- Sharp, modern (productivity, developer tools): Space Grotesk 700 + Inter, or Sora 700 + Manrope.
- Playful (kids, creative): Syne 800 or Baloo 2 + Nunito.

Loading: add preconnect and one stylesheet link to index.html (fonts.googleapis.com and fonts.gstatic.com, display=swap, only the weights used), then set --font-display and --font-sans in tokens.css with a system fallback stack. Three weights total at most. If the product must work offline or the brief forbids third-party requests, use the system stack and get personality from weight, size and tracking instead.

Scale (ratio 1.25 from a 16px body): 14, 16, 20, 25, 31, 39, 49, 61. Headlines: weight 700 to 800, line-height 1.05 to 1.2, tracking -0.02em. Body: line-height 1.5 to 1.6, line length 45 to 75 characters (a max-width in ch, not a fixed column). Numbers in stat tiles use the display face. Do not use all caps for labels; if a small spaced uppercase heading is truly right for the brand, use it once.

## 4. Space, shape and depth

- Spacing is a 4px scale (the --space tokens). Pick from it; never invent 13px. Related things sit closer together than unrelated things (proximity is hierarchy). Sections breathe: 64 to 96px between sections on desktop, 40 to 56px on a phone. Card padding 24px (16px on a phone).
- One container width (the --container token), consistent gutters, a grid that the layout snaps to. Break the grid once, on purpose, for the signature moment.
- Radius has a hierarchy: pills for buttons, chips and tabs; 1.5 to 2.5rem for cards and hero shapes; smaller for inputs. Same family of curves everywhere.
- Depth: soft, wide, low-opacity shadows; cards float over a color field. Use at most three elevations (flat, card, overlay). Borders are for inputs and dividers, not for every box.

## 5. Layout patterns that look designed

- Landing: left-aligned headline of 3 to 7 words that says what it does, one supporting sentence, one primary action and one quiet one; the right side is the product itself (a real screen, a photo, an illustration or a bold shape), never grey placeholder bars. Then proof or value in a different rhythm than the hero (not three identical cards).
- App home: a greeting or status block first (the hero card), then the one or two things the user came to do, then everything else. Lists beat cards for anything the user scans.
- Lists and tables: generous row height (56px+), the title and one muted line, status on the right, actions on hover and focus.
- Forms: one column, labels above, hints below, errors next to the field, a single primary button, the error summary at the top when there are several.
- Empty states: an invitation (what this is for, the first action), never "No data".
- Mobile: design the phone first. 44px minimum touch targets, a floating bottom nav (BottomNav) for the 3 to 5 main places, one sticky primary action, no hover-only controls.

## 6. The one memorable thing

Pick ONE signature moment per product and keep everything else quiet: a ghosted oversized wordmark, a big rotated or cropped headline, a gradient color field with the product screen floating on it, a bold geometric shape pair, a full-bleed brand color with a single white card, a textured background (fine contour lines, dots, grain) used once. State which one in design-system.md. Decorative accents are few, purposeful and aria-hidden.

## 7. Imagery and icons

- Use real imagery when the product has any (food, products, people). When there is none, use inline SVG illustration, shapes or gradients that fit the palette. Do not hotlink random photos; generate SVG or use files the project owns. Every meaningful image has alt text; decorative ones have an empty alt.
- Icons: inline SVG, 24px grid, 2px rounded strokes, one style across the app, never mixed sets. Icon-only buttons need an aria-label.

## 8. Motion and states

- Motion answers actions (press, open, confirm) at 120 to 200ms with the ease token. At most one orchestrated page-load moment. Always honor prefers-reduced-motion.
- Every interactive element has hover, focus-visible, active, disabled and busy states; every list has loading (skeleton), empty and error states with real copy; every form shows inline errors and success feedback.
- Copy is part of the design: buttons say what happens, one action keeps one name everywhere, errors say what went wrong and how to fix it, and the voice matches the brand.

## 9. Design QA rubric (score each 1 to 5; pass means no score under 3 and an average of 4 or more)

1. Hierarchy: the eye lands on one thing first, then the next; headline, action and content are unmistakable.
2. Color: a clear dominant hue, the accent used with restraint, light and dark both intentional.
3. Type: the scale is consistent, the display face has character, body text is comfortable.
4. Space: rhythm is consistent on the 4px scale, sections breathe, nothing is cramped or floating.
5. Consistency: the same component looks the same everywhere; one radius family, one shadow family, one icon style.
6. Polish: no placeholder content, no broken or empty-looking areas, all states built, nothing clipped or overflowing.
7. Responsive: the phone layout is designed (not just stacked), tap targets are large, nothing scrolls sideways.
8. Accessibility: contrast passes in both themes, focus is visible, everything works by keyboard, images have alt text.
9. Distinctiveness: it could not be mistaken for the template or for any other product; the signature moment is clear.

Findings use the rubric names, say which page and which screenshot, and say what to change.
`;
