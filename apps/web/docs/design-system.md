# Marketing OS design system: Figma to code mapping

Status: **partly verified** (16 Dec 2026). Foundations come from the Figma file; component specs
come from the plugin that builds the Figma screens; some component states are still unverified.

Code: tokens in `apps/web/src/app/globals.css` (Tailwind `@theme`), components in
`apps/web/src/components/ui/`, live preview at `/design`.

## Sources

| Tag     | Source                                                                                                                     | How it was read                                                                                                                                                                                                             |
| ------- | -------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **[F]** | Figma file `XS3NuFfgR2EnYWKM9GJlZx` ("Marketing OS, Complete Product Design V1"), page "Cover, Design System & Components" | Figma MCP connector: page structure, colour-token frame (names and hex values), `get_variable_defs` on the Button set, full design context of "Spacing, radius, elevation"                                                  |
| **[P]** | `Marketing_OS_V32_plugin/source/rt.js` (V3.2 screen-builder plugin, same file)                                             | Read as text. Its fallback component builders give sizes, paddings, radii and colours. They are used when a Figma component is missing, so they encode the intended spec but may differ in detail from the drawn components |
| **[A]** | Accessibility deviation                                                                                                    | The Figma value fails WCAG 2.2 AA in that use; the reason is given below                                                                                                                                                    |
| **[U]** | Unverified                                                                                                                 | No Figma or plugin value found; check against the Figma component                                                                                                                                                           |

**Access limit.** The Figma connector is on the Figma **Starter plan**, whose MCP call limit was
reached after 4 calls ("You've reached the Figma MCP tool call limit on the Starter plan"). The
component sets (Button `2:50`, Badge `2:66`, Input `2:111`, MessageBar `2:132`, Toast `2:170`),
the App Shell page (`1:2`) and the wireflow page (`1:3`) were listed but their styles could not
be read. Everything tagged [U] waits on one of: a higher Figma plan, a Dev Mode export, or
screenshots of those frames.

## Foundations

### Colour [F]

All 24 tokens from the "Colour tokens" frame. Seven are bound Figma variables
(`get_variable_defs`): primary, primaryHover, text, surface, border, error, white.

| Figma token        | Value   | CSS token (`--color-…`)                 | Used for                                                |
| ------------------ | ------- | --------------------------------------- | ------------------------------------------------------- |
| color/primary      | #0078D4 | `brand`                                 | primary button, links, focus ring, selected chip edge   |
| color/primaryHover | #106EBE | `brand-hover`, `brand-fg`               | hover; brand text on tints [A]                          |
| color/primaryLight | #EFF6FC | `brand-tint`                            | selected chip, info badge, selected nav item [P]        |
| color/bg           | #F5F5F5 | `canvas`                                | app background, neutral badge, disabled field [P]       |
| color/surface      | #FFFFFF | `surface`                               | cards, tables, inputs, header                           |
| color/subtle       | #FAFAFA | `surface-subtle`                        | sidebar, table header row [P]                           |
| color/text         | #242424 | `fg`                                    | primary text                                            |
| color/text2        | #616161 | `fg-muted`, `fg-subtle`, `stroke-hover` | secondary text, hints, table headers, input bottom edge |
| color/text3        | #8A8A8A | `fg-disabled`                           | disabled text only (3.5:1)                              |
| color/border       | #D1D1D1 | `stroke-strong`                         | card, table, input, button and chip edges [P]           |
| color/divider      | #E0E0E0 | `stroke`                                | table row dividers [P]                                  |
| color/success      | #107C10 | `success`                               | success text and icons                                  |
| color/successBg    | #DFF6DD | `success-tint`                          | success badge                                           |
| color/warning      | #F7630C | `warning`                               | warning icons and borders only                          |
| color/warningBg    | #FFF4CE | `warning-tint`                          | warning badge                                           |
| color/error        | #D13438 | `danger`                                | danger button, field error edge and message, error icon |
| color/errorBg      | #FDE7E9 | `danger-tint`                           | error badge                                             |
| color/info         | #0078D4 | = `brand`                               |                                                         |
| color/infoBg       | #EFF6FC | = `brand-tint`                          |                                                         |
| color/placeholder  | #EDEBE9 | `placeholder`                           | skeletons, image placeholders [P]                       |
| color/dark         | #242424 | `dark`                                  | toast background [P]                                    |
| color/white        | #FFFFFF | `white`                                 | text on primary, danger and dark                        |
| color/scrim        | #000000 | `black`                                 | dialog backdrop at 40% [P]                              |

Plugin-only colours [P]: `#8A3707` warning badge text (`warning-fg`), `#6CCB5F` success icon on the
dark toast (`success-on-dark`).

### Typography [F]

Figma shows Inter; the cover notes that Segoe UI was not available in Figma. The plugin uses
**Segoe UI** (Regular, Semibold, Bold) when installed and Inter otherwise, so the app's stack is
`Segoe UI Variable Text, Segoe UI, Inter, system-ui, …`. No web font is downloaded.

| Figma style              | Size / line height    | CSS token                               |
| ------------------------ | --------------------- | --------------------------------------- |
| Display                  | 40/52                 | `text-display`                          |
| Large title              | 32/40                 | `text-large-title`                      |
| Title 1                  | 28/36                 | `text-title-1`                          |
| Title 2                  | 24/32                 | `text-title-2` (page titles)            |
| Title 3                  | 20/28                 | `text-title-3` (dialog titles)          |
| Subtitle                 | 16/22                 | `text-subtitle` (card titles)           |
| Body strong / Body       | 14/20                 | `text-body` + `font-semibold`           |
| Caption strong / Caption | 12/16                 | `text-caption` (+ `font-semibold`)      |
| (plugin only) 13px       | 13/18 [U line height] | `text-small` (chips, table headers) [P] |

### Spacing [F]

2, 4, 8, 12, 16, 20, 24, 32, 40, 48 px. Tailwind's default 4px step provides all of them
(`0.5, 1, 2, 3, 4, 5, 6, 8, 10, 12`); no override. The plugin also uses 6, 10 and 11 px
(button gap, input and chip padding, table cells).

### Radius [P]

The Figma file has no radius tokens; these come from the plugin builders.

| Value | CSS token      | Used by                                           |
| ----- | -------------- | ------------------------------------------------- |
| 2     | `rounded-sm`   | checkbox                                          |
| 4     | `rounded-md`   | buttons, inputs, selects, nav items, message bars |
| 6     | `rounded-lg`   | cards, tables, lists, toasts, KPI cards           |
| 8     | `rounded-xl`   | dialogs                                           |
| pill  | `rounded-full` | badges (radius 10 on 20px), chips (radius 12)     |

### Elevation [F]

Effect styles `MOS/Shadow 2, 4, 8, 16, 28, 64` (exact values), as `shadow-2` … `shadow-64`.
Aliases: `shadow-bar` = Shadow 2 [U], `shadow-flyout` = Shadow 16 [U],
`shadow-dialog` = 0 8 32 rgba(0,0,0,.24) [P]. Cards use a 1px border, not a shadow [P].

## Components

| Component         | Figma                                                                                 | Spec applied                                                                                                                                                                                 | Unverified [U]                                                                                 |
| ----------------- | ------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Button            | set `2:50`: Primary, Secondary, Subtle, Danger × Rest, Hover, Pressed, Disabled; 32px | [P] height 32, padding 6×16, radius 4, gap 6, 14px semibold. Primary: brand fill, white. Secondary: surface, border edge, text. Subtle: no fill, **primary text**. Danger: error fill, white | hover/pressed/disabled fills; danger hover (`#A4262C`); `sm`/`lg` sizes are ours               |
| TextField, Select | Input `2:111`: Rest, Focus, Filled, Error, Disabled; 280×32                           | [P] 32 high, padding 6×10, radius 4, border edge, error edge when invalid, `bg` when disabled. [A] bottom edge text2                                                                         | focus style (we use a brand outline), label size and weight                                    |
| Badge             | `2:66`: success, warning, error, info, neutral; 20 high                               | [P] padding 2×8, pill, 12px semibold; fills successBg / warningBg / errorBg / infoBg / bg; text success / #8A3707 / **danger-fg [A]** / **primaryHover [A]** / text2                         |                                                                                                |
| Chip              | (no set; plugin "tags")                                                               | [P] padding 4×10, pill, 13px; selected: primaryLight fill, primary edge, medium weight, **primaryHover text [A]**                                                                            | check mark on selected chips is ours (non-colour cue); remove button is ours                   |
| Card              | (plugin "card")                                                                       | [P] surface, 1px border, radius 6, padding 16, gap 12                                                                                                                                        |                                                                                                |
| Table             | (plugin "table")                                                                      | [P] surface, border edge, radius 6, subtle header row, 13px semibold text2 headers, cells 10×12 (header) and 11×12 (body), divider between rows, 14px body                                   | row hover fill                                                                                 |
| Modal             | (plugin "dialog")                                                                     | [P] scrim 40%, surface, radius 8, padding 24, gap 16, shadow 0 8 32 .24                                                                                                                      | width (plugin: `min(screen − 48, 2 × w)`, default w 360); title style                          |
| Toast             | `2:170`: Success, Error, Info                                                         | [P] **dark fill**, white 14px text, radius 6, padding 12×16, gap 10, success icon #6CCB5F                                                                                                    | icon colours for error and info (status colours used, ≥ 3:1 on dark); our extra Warning intent |
| EmptyState        | (plugin "state")                                                                      | [P] gap 10, padding 16 vertical (ours: 40)                                                                                                                                                   |                                                                                                |
| Skeleton          | (plugin "image" placeholder)                                                          | color/placeholder fill                                                                                                                                                                       |                                                                                                |
| AppShell          | page `1:2` (not read)                                                                 | [P] header surface, padding 8×24 (mobile 10×16), 48 high; sidebar subtle, padding 12×8; nav item radius 4, selected primaryLight; mobile bottom nav                                          | header bottom edge (we use Shadow 2); shell is Day 2                                           |

Figma sets not implemented on Day 1 (later screens): Checkbox `2:78`, Switch `2:87`, Radio `2:95`,
MessageBar `2:132`, Tab `2:141`, Avatar `2:154`, KPI card `2:185`, Approval card `2:214`.

## Accessibility deviations [A]

Measured with the WCAG 2.x contrast formula; AA needs 4.5:1 for text and 3:1 for control edges and
icons.

| Where                          | Figma / plugin value    | Ratio | Used instead                                | Ratio |
| ------------------------------ | ----------------------- | ----- | ------------------------------------------- | ----- |
| Info badge, selected chip text | primary on primaryLight | 4.15  | primaryHover #106EBE                        | 4.82  |
| Error badge text               | error on errorBg        | 4.18  | `danger-fg` #A4262C [U value]               | 6.15  |
| Input edge                     | border #D1D1D1 on white | 1.53  | border + text2 bottom edge (Fluent pattern) | 6.19  |
| Subtle button hover text       | primary on #F5F5F5      | 4.16  | primaryHover on hover                       | 4.8   |
| Warning text anywhere          | warning #F7630C         | 3.11  | plugin's own #8A3707                        | 7.26  |

## Responsive

Figma frames are **1440 / 1024 / 390** (cover). The plugin builds a mobile header and bottom nav
for 390 and a sidebar rail for narrow desktop; those belong to the Day 2 shell. Day 1 components
are checked at 1440, 1024, 768 and 390.

## To finish this mapping

1. Read the component sets listed above (Button, Input, Badge, Toast, MessageBar) and the App
   Shell page `1:2`: needs more Figma MCP calls than the Starter plan allows, a Dev Mode export,
   or screenshots.
2. Confirm or replace every [U] value, then remove the tag in `globals.css`.
3. Ask the designer whether the [A] deviations can go into the Figma file, so design and code
   stay identical.
