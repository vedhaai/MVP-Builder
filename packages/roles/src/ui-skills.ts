/**
 * UI design skills: compact playbooks for accessibility review, design critique, token systems,
 * component composition, UX copy and handoff. Distilled from the skills ranked in
 * https://top-agent-skills.com/top-skills-for-frontend-design (accessibility-review, design-critique,
 * theme-factory, design-system, composition-patterns, ux-copy, design-handoff). Written to
 * .claude/skills/mvpb/design-skills.md by `mvpb init`.
 * No backticks or dollar-brace in the text below (it lives in a template literal).
 */
export const UI_DESIGN_SKILLS = `# UI design skills

Seven short playbooks. design-craft.md says what to build; these say how to check and structure it. The designer uses 3, 4, 6 and 7 while writing the design; the coder uses 2, 3, 4, 5 and 6 while building; the reviewer uses 1 and 2 on every UI checkpoint. Where the user's brief pins a direction, follow that.

## 1. Accessibility review (WCAG 2.1 AA)

Run it on every page, in both themes, before calling UI work done. Report each finding as: page, element, rule, fix.

- Contrast: body text 4.5:1, large text (24px, or 19px bold) 3:1, UI boundaries and icons 3:1. Check text on gradients and images at the worst spot, and check the disabled and placeholder colors too.
- Keyboard: every control reachable by Tab in reading order; no keyboard traps; a visible focus ring (never outline: none without a replacement); a skip-to-content link; modals trap focus and return it on close; Escape closes overlays.
- Targets: at least 44 by 44px on touch layouts (24px absolute minimum on desktop), with space between neighbours.
- Semantics: one h1 per page, headings in order, landmarks (header, nav, main, footer), real buttons and links (a button acts, a link navigates), lists as lists, tables with header cells.
- Forms: every input has a visible label tied by for/id; errors are text, not just color, tied with aria-describedby; required fields are stated; autocomplete attributes set; do not rely on placeholder as the label.
- Images and icons: meaningful images have alt text that says what they convey; decorative ones have empty alt or aria-hidden; icon-only buttons have an aria-label.
- Meaning is never color alone: pair status color with an icon or word.
- Motion: honor prefers-reduced-motion; nothing flashes more than 3 times a second; auto-playing motion can be paused.
- Zoom and reflow: usable at 200 percent zoom and 320px wide with no horizontal scroll; text can be resized; no fixed heights that clip text.
- Dynamic content: loading, success and error changes are announced (aria-live polite for status, assertive only for errors); page title changes with the route.
- Not a replacement for a real screen reader pass; list what you could not verify.

## 2. Design critique

Critique from the user's goal outward, in this order, and stay specific.

1. Goal: what is this screen for, and can a new user do it in under a minute?
2. Hierarchy: squint at the screenshot; does the eye land on the primary thing, then the next? One primary action per view.
3. Usability: the shortest path to the main task, no dead ends, recoverable mistakes, clear state of the system.
4. Consistency: same component, same look and name everywhere; tokens, not one-off values.
5. Motion and states: hover, focus, active, disabled, loading, empty, error all exist.
6. Polish: alignment, rhythm on the spacing scale, no clipped or placeholder content.

Format: what works (keep it), what to change (most important first), why it matters for the user, the concrete fix. Name the rubric item from design-craft.md for each. Praise only what is true; vague feedback ("make it pop") is a failed critique.

## 3. Token system from a seed

Turn the brief (subject, audience, mood) into tokens before any component exists.

- Color: one dominant hue, one accent, neutrals tinted toward the hue. Build a 10-step ramp per hue; map steps to roles (surface, surface-raised, border, text, text-muted, accent, accent-text, success, warning, danger). Define light and dark as separate role maps, never by inverting.
- Type: one display face with character and one text face; a modular scale (1.2 to 1.333); named steps (display, h1, h2, body, small); line height 1.1 to 1.2 for display, 1.5 to 1.7 for body.
- Space: 4px base scale. Radius: 2 or 3 named sizes. Shadow: three elevations. Motion: duration and ease tokens.
- Name tokens by role (--color-text-muted), not by value (--grey-600). Components read only role tokens; a raw hex or pixel value in a component is a defect.
- Show it: the /styleguide page renders every token and component state, in both themes.

## 4. Design-system hygiene

- Audit for: hardcoded colors and sizes, near-duplicate values (13px and 14px), two components doing one job, inconsistent naming, missing states, missing dark values.
- Document each component: purpose, variants, states, props, accessibility notes, one do and one do-not.
- Extend by reusing first: new pattern means check existing tokens and components, compose them, and only then add a variant. Add a token only when two or more places need it.
- Name things for what they are (Button, Field, Card), keep variants few (primary, secondary, quiet, danger), keep sizes to 2 or 3.

## 5. Component composition

- Avoid boolean-prop sprawl (isLarge, isOutlined, isDanger, hasIcon). Use a variant prop with a few named values, or split into parts.
- Prefer compound components for anything with structure: Card with Card.Header, Card.Body, Card.Footer; Tabs with Tabs.List and Tabs.Panel. Shared state lives in the parent and is passed by context.
- Children over configuration: pass content as children or slots instead of title, subtitle, footerText props.
- Controlled and uncontrolled both supported for inputs, tabs and disclosures; forward refs and spread remaining props to the root element so className, aria-* and data-* work.
- Keep pages thin: pages compose components, components own their states (loading, empty, error), and shared logic moves into hooks or helpers.
- When the project uses a component library such as shadcn/ui, use its components and conventions as they are, extend with variants, and do not fork or restyle from scratch.

## 6. UX copy

- Buttons say what happens (Save changes, Send invite), not OK or Submit. One action keeps one name everywhere.
- Errors say what went wrong, why if known, and how to fix it, in plain words, without blame or codes: "That email is already registered. Sign in instead, or use another address."
- Empty states invite: what this space is for and the first action. Never "No data".
- Confirmations for destructive actions name the thing and the consequence: "Delete 'Q3 plan'? This cannot be undone." Buttons: Delete plan / Keep plan.
- Onboarding and hints are short and show up at the moment of need; labels are nouns, instructions are verbs.
- Match the brand voice stated in design-system.md; keep it consistent across headings, buttons, errors and emails.

## 7. Design handoff

The design files must be enough for the coder to build without guessing. For every page include: layout at phone, tablet and desktop widths; tokens used (never raw values); component list with variants and props; every state (default, hover, focus-visible, active, disabled, loading, empty, error, success) with its copy; responsive rules (what stacks, hides or reorders); keyboard order and focus behavior; motion (what, duration, ease, reduced-motion fallback); edge cases (long text, very long names, zero, one and many items, slow network, no permission). Anything left unspecified is a bug in the design.
`;
