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

## What they have in common (apply these)

- **The palette comes from the subject**: food is warm, juice takes the fruit's purple, a planner is calm and cool. Choose one dominant hue family and one or two supporting colors, then use the accent only where something can be acted on.
- **Radius has a hierarchy**: pills for buttons, chips and tabs; roughly 1.5 to 2.5rem for cards and hero shapes; smaller for inputs. Do not give everything one radius.
- **Shadows are soft and wide**, never a thin grey outline. Cards float over a color field.
- **Navigation and filters are pills**: segmented tabs, filter chips, a floating bottom bar, a glowing active state.
- **Type has personality**: a heavy or wide display face for headlines, set large, with generous space; quiet body text. Expressive type (oversized, rotated, cropped, ghosted) is used once, as the memorable element.
- **Imagery or illustration leads** when the product has any; otherwise a bold geometric shape or gradient does the job. Never grey placeholder bars in a finished page.
- **One memorable thing per screen**, everything else quiet. Decorative accents are few and purposeful.
- **Light and dark are both designed**, not inverted.

## Watch out for

- Contrast: bright oranges and yellows fail AA as text on white. Use them for fills with dark text, and a darker step of the hue for text and links. Check both themes.
- Copying: the same kit on every product is the generic default. If your plan looks like one of these, change the hue, the shapes and the type.
- Motion: one orchestrated moment at most; respect reduced motion.
`;
