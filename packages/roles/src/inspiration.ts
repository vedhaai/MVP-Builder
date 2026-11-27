/**
 * A small reference board the designer studies before art direction. These are lessons from real
 * designs the user pointed at, not looks to copy: a product takes the method, then chooses its own
 * palette and shapes from its own subject.
 */
export const DESIGN_INSPIRATION = `# Design inspiration

Read this before writing design-system.md. These designs differ completely on the surface and share one method: the look comes from the product's subject, and a few bold choices are made with confidence. Take the method, never the look. A different product gets a different palette, shapes and type.

## What the references show

1. **Warm gradient UI kit (a social app, orange to red-orange on near-black and off-white).** Light and dark are designed as an equal pair and shown side by side. Large rounded gradient shapes bleed off the edge of the page and the screens sit on them. A huge ghosted wordmark sits behind the title. Muted text is a warm grey; the accent is used only for action and status.
2. **Shopping app (cobalt blue and coral on cool grey).** Color blocking: big flat fields of blue and coral behind the screens. A wide, heavy display typeface set huge, rotated and cropped by the edge. Product photography fills the top half of each screen. One full-width pill call to action in the single brand blue; a small orange tag for "Sale".
3. **Food delivery app (peach and orange, monochrome and warm).** Everything is one hue family: peach background, cream cards, orange accents. Very rounded cards, filter chips, a segmented tab bar, a floating pill bottom bar. A faint topographic line texture adds depth without noise. Food photography is the hero.
4. **Reminder app (cool grey, one indigo, white cards).** Restraint: a single accent for the active state, with a soft glow under the active pill. White cards with generous radius float on a grey field. A timeline with small status icons (done, waiting). Lots of space; type stays quiet.
5. **Juice app (saturated purple gradient, white card, yellow accents).** The product's own color floods the whole screen. One big white card holds the hero image. Small geometric accents (stripes, a ring) in a contrasting yellow add playfulness. A spaced uppercase heading, a pill button with a soft shadow, pagination dots.

## Web app references (sign-in, landing, dashboard, list pages)

The five above are mobile and brand-led. For a web product with accounts and data, also study these. They are lessons in structure and polish, not looks to copy.

6. **Split-screen sign-in (Sellora, SoftQA, Payoneer, Adon).** The form fills one half: logo top left, a short "Welcome back" heading with one line of subtitle, labelled fields (icon inside the field, a show/hide eye on the password), "Remember me" and "Forgot password?" on one row, one full-width primary button. The other half is a brand panel: a bold headline, a product preview or a customer quote with a name and role, or a row of logos. It is a gradient or a solid brand colour, with rounded corners and a margin around it. Sign-up is the same layout. A centered card on a soft gradient (with a small icon tile above the title) is the quieter alternative for short flows such as forgot password.
7. **Marketing landing (SmartLens).** A floating, rounded navbar with a blurred background and a single filled button. A very large centered headline where one phrase takes the accent colour. One sentence of support, then a filled primary and a muted secondary button. A rich product visual (a 3D shape, a product shot or a stack of real UI cards) sits under the fold.
8. **Dashboard shell (Adon, AI Manager).** A left sidebar with grouped sections (small spaced labels such as OVERVIEW, TOOLS, MANAGER), an icon on every item, a filled pill for the active item, and a support link at the bottom. A top bar with a search field, notifications and an avatar, and breadcrumbs above the page title. The page title sits left with its main actions (Export, New) on the right.
9. **KPI cards and data tables.** A row of four stat cards: an icon tile, a trend chip (green up, red down, with the percentage), a quiet label and a large number, often "value / target". Under them a card with a table: a toolbar (search, filter, download), a person or item with an avatar and a one-line subtitle, a stage with a progress bar, status badges (green, amber, red, purple, grey), a relative time ("5 min ago") and row actions on the right. Bar charts use soft tints of one hue and highlight the key bar.

Auth pages never show Google, Apple or other social login buttons unless the product spec asks for them: a button that does nothing is worse than no button.

## What they have in common (apply these)

- **The palette comes from the subject**: food is warm, juice takes the fruit's purple, a planner is calm and cool. Choose one dominant hue family and one or two supporting colors, then use the accent only where something can be acted on.
- **Radius has a hierarchy**: pills for buttons, chips and tabs; roughly 1.5 to 2.5rem for cards and hero shapes; smaller for inputs. Do not give everything one radius.
- **Shadows are soft and wide**, never a thin grey outline. Cards float over a color field.
- **Navigation and filters are pills**: segmented tabs, filter chips, a floating bottom bar, a glowing active state.
- **Type has personality**: a heavy or wide display face for headlines, set large, with generous space; quiet body text. Expressive type (oversized, rotated, cropped, ghosted) is used once, as the memorable element.
- **Imagery or illustration leads** when the product has any; otherwise a bold geometric shape or gradient does the job. Never grey placeholder bars in a finished page.
- **One memorable thing per screen**, everything else quiet. Decorative accents are few and purposeful.
- **Light and dark are both designed**, not inverted.
- **Pages behind sign-in are never empty shells.** Show real structure from day one: stat cards, a table or list with search and filters, status badges and an empty state that invites an action. "Coming soon" is not a page.
- **Status is a badge, change is a chip**: small rounded labels with a tinted background and a dot or arrow, never bare coloured text.

## Watch out for

- Contrast: bright oranges and yellows fail AA as text on white. Use them for fills with dark text, and a darker step of the hue for text and links. Check both themes.
- Copying: the same kit on every product is the generic default. If your plan looks like one of these, change the hue, the shapes and the type.
- Motion: one orchestrated moment at most; respect reduced motion.
`;
