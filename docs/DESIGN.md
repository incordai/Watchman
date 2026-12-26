# Watchman-RUST — Design System & UI Specification

## Index
- brand and identity: Watchman name, voice, Zen Dots wordmark, and liquid-glass character
- layout and navigation: window shell, sidebar rail, top bar tabs, dockable terminal, and responsive breakpoints
- typography and type scale: bundled Geist font families and every semantic text role
- colour palette: dark and light liquid-glass tokens and semantic accents
- spacing scale: layout rhythm, radii, borders, and surface elevation rules
- components: glass buttons, inputs, cards, popovers, question forms, and visual data cards
- motion and animation: 60 FPS GPU springs, dot fields, pet sprites, and reduced-motion behavior
- imagery and icons: bundled vector icon libraries, favicons, thumbnails, and visual previews
- states: empty, loading, streaming, error, approval-pending, and success states
- accessibility: contrast targets, keyboard focus, tooltips, roles, and screen-reader grids
- app checklist: mandatory quality bar every screen and panel must satisfy

## Brand and Identity
Watchman is the calm, high-trust desktop command center of Incord AI. Its visual identity pairs translucent Windows 11 Acrylic/Mica liquid glass with crisp monochrome surfaces, restrained semantic color accents, and the geometric `Zen Dots` wordmark (`WATCHMAN` / `INCORD`). Copy is direct, human, concise, and action-oriented—never verbose filler or raw debug JSON.

## Layout and Navigation
The desktop window uses a structured three-region shell rendered natively in Rune:
- **Top Bar (`38px`)**: Window drag strip, workspace/session/terminal/browser tabs, quick search (`Ctrl+K`), Quick Composer (`Ctrl+Shift+K`), Watchman Live stage (`Ctrl+Shift+L`), notifications drawer (`Ctrl+Shift+N`), and native window controls.
- **Collapsible Left Sidebar Rail (`240px–280px`, toggle `Ctrl+B`)**: Primary navigation across Projects, Sessions (including live orchestrator sub-workers), Chat (UMA), Memory (Graph/Topics/DNA), Network (Team Globe), Design Studio, Automations/Audit, and Settings (`Ctrl+,`).
- **Main Stage + Dockable Terminal**: Responsive fluid content area (`grow(1.0)`, `min_w(0.0)`, `min_h(0.0)`) with optional right-edge transparent `34px` `PromptOutline` rail, side-by-side split browser/terminal panes, and a resizable `ProjectTerminalDock` attachable to Bottom, Top, Left, or Right (`Ctrl+\``). Every horizontal row uses `.wrap()` or `.min_w(0.0)` truncation so text never overflows or clips at narrower window widths.

## Typography and Type Scale
All typography uses bundled local fonts registered in `watchman-theme` (zero network font fetches):
- **Brand Wordmark**: `Zen Dots` (`typo::brand()`, 15–18 pt) — reserved strictly for the Watchman/Incord logo even when the user switches UI font presets.
- **Primary UI Stack**: `Geist Mono` (default), switchable live in Settings -> General to `Geist`, `Geist Serif`, or `Geist Pixel` (`Square`, `Grid`, `Circle`, `Triangle`, `Line`).
- **Type Steps**: `display` (22 pt bold), `h1` (18 pt semibold), `h2` (15 pt semibold), `body` / `body_medium` (13 pt), `label` (12.5 pt medium), `small` (12 pt), `badge` (10.5–11 pt), and `mono` (12.5 pt fixed-width for code, diffs, and terminal cells).

## Colour Palette
Every semantic color is defined in `WatchmanTheme` (`crates/watchman-theme`) for both Dark and Light appearances:
- **Dark Mode**: Transparent Acrylic backdrop (`#0d1016` tint at glass opacity), sidebar surface `#12151d`, raised cards `#181c26`, hairline strokes `rgba(255,255,255,0.09)`, primary text `#eef2f6`, muted `#9aa5b4`, faint `#6b7688`, accent `#4da3f5`, sage/success `#4ade80`, amber/warning `#fbbf24`, danger `#f87171`.
- **Light Mode**: Translucent frost backdrop (`#f6f8fb` tint), sidebar surface `#eef1f6`, raised cards `#ffffff`, hairline strokes `rgba(15,23,42,0.10)`, primary text `#1b2029`, muted `#526071`, faint `#7b8794`, accent `#2563eb`, sage/success `#16a34a`, amber/warning `#d97706`, danger `#dc2626`.
- **Design Kit Integration**: Visual question cards render exact engine-provided Light and Dark palette swatches (`GET /v1/design/palette?seed=...`) and Light/Dark background presets (`GET /v1/design/backgrounds`).

## Spacing Scale
Watchman follows a strict 4 px spacing rhythm across every view and component:
- `2–4 px`: tight icon-group gaps and chip padding.
- `6–8 px`: standard control gaps, badge spacing, and compact card padding.
- `10–12 px`: form field padding, list row padding, and card interior margins.
- `16–20 px`: section separation, modal padding, and page gutter margins.
- **Border Radii**: `4 px` inline micro-chips, `6–8 px` buttons/inputs/chips (`dim::RADIUS_CHIP`), `10–12 px` cards and modals. Full pill capsules (`999 px` / `radius >= h/2`) are forbidden globally and guarded by `watchman-kit::tests::no_rounded_pills_anywhere_in_workspace`.

## Components
All reusable UI elements live in `crates/watchman-kit` and share consistent glass and subtle neumorphic edge cues (`neu_raised`, `neu_inset`, `with_glass_surface_edge`, `with_glass_pressed_edge`):
- **Buttons (`button`, `icon_button`)**: Primary, Secondary, Subtle, Ghost, and Danger variants in `Sm`/`Md` sizes with hover/press highlights and tooltips.
- **Inputs (`glass_input`)**: Inset translucent field with optional leading icon, focus border accent, and IME support.
- **Popovers & Modals (`glass_popover`, `glass_modal`)**: Anchored glass overlays with backdrop dismiss and `Escape` keyboard closing.
- **Question & Approval Cards (`question_card.rs`, `notices.rs`)**: Selection-based interactive option rows, multi-select checkboxes, color swatch strips, Light/Dark background gallery pickers, custom "Other…" input, and fail-closed approve/revise/deny controls.
- **Visual Data Cards**: Weather cards, tabbed Market charts, News/TrendKia cards with favicons and thumbnails, X post cards, and inline Whiteboard canvases.

## Motion and Animation
Animations run at 60 FPS inside Rune's GPU poll loop only while their owning view or activity is visible (zero idle CPU burn):
- Interactive spring/repulsion dot-field physics on Chat onboarding/greetings and Studio banners (`DotFieldSim`).
- Smooth 3D rotations for Team Network Globe (`3 deg/s`), Memory 3D Atlas orbit, and DNA Double-Helix.
- Neumorphic thinking dots active only while an AI/subagent turn is busy; closed sessions stop all mascot animations immediately.
- MiniBar pet sprite animations run smoothly when visible and pause in voice/air modes; all decorative motion honors reduced-motion preferences.

## Imagery and Icons
- **Icons**: 100% bundled vector icons in `crates/watchman-icons` (`lucide`, `hugeicons`, `material`, and provider logos) rendered via `glass_icon(t, icon, size, color)` for crisp HiDPI scaling.
- **Remote Media**: Website favicons and article thumbnails are fetched asynchronously off-thread into a bounded local cache, triggering an immediate repaint when decoded; broken or missing images fall back gracefully to clean publisher badges.
- **Design Studio Assets**: Relative `/v1/memory/studio/files/{name}` outputs resolve to the live `inmem` origin before GPU texture upload.

## States
Every screen and async panel defines explicit visual handling for all five states:
- **Empty**: Clear, calm guidance explaining why the list is empty and offering the primary action (e.g., `+ New Terminal`, `Start a session`, `Connect provider`).
- **Loading / Streaming**: Live status label (`Thinking…`, `Searching Inveda & sources…`, `Synthesizing live tool results…`), animated thinking dots, and progressive token streaming without layout jumping.
- **Approval Pending**: Highlighted `Approval` badge with live expiry countdown, inline session card when the window is active, or floating/mobile notification when minimized.
- **Error / Offline**: Non-blocking danger/warning banner or toast naming the exact service/endpoint and the recovery action (`Retry`, `Open Settings -> Services`).
- **Success**: Brief auto-dismissing toast (`5s`) confirming completed writes, clipboard copies, or merged worker tasks.

## Accessibility
- Every interactive control sets explicit `.role(...)`, `.label(...)`, and `.help(...)` tooltip attributes, with minimum `22x22 px` icon hit targets and `28–34 px` row targets.
- Text contrast targets WCAG AA (`>= 4.5:1` for primary body copy, `>= 3:1` for UI chrome and borders) in both Dark and Light themes.
- Full keyboard navigation supports `Tab` focus rings, `Escape` dismissal for every popover/modal/search bar, `Ctrl+C`/`Ctrl+V`/`Ctrl+Shift+F` in the terminal grid (`rune::grid()` exposes accessible reading lines), and screen-reader labels.

## App Checklist
Every screen and new component in Watchman-RUST must pass this checklist before merge:
1. Real top/section header identifying the view and primary controls without clipping.
2. Platform-native navigation (sidebar rail, top-bar tabs, keyboard shortcuts) with zero orphaned routes.
3. Consistent footer/status bar showing active provider/model, usage, notices, and terminal dock toggle.
4. Designed empty, loading, error, and success states—never blank black boxes or raw JSON dumps.
5. Full responsive use of available width/height (`grow(1.0)`, `min_w(0.0)`, `.wrap()`), zero text overflow, zero rounded pill violations, and zero files reaching 2,000 lines.
