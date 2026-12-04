# Sheet Plus

A calm, high-efficiency upgrade to Herdr `0.1.20`'s Sheet (`main`) layout built for running multiple repositories and coding agents in parallel. It preserves the seamless native Sheet aesthetic while adding automatic project favicons and pinned spaces, an active-first Agents panel with live 1-line terminal tail previews, a native right-hand `Repos` panel (`Git Sweep` + 4-layer filtered local dev server `Ports`) alongside `Files` and `Changes`, a `↓ Bottom` scrollback pill in pane headers, and `Cmd+Click` inline image preview plus direct editor jump.

![Sheet Plus](preview.png)

## What you see

- **Left sidebar (`268 px` default, foldable to `44 px` / `76 px` rail or hidden via Settings → Look):**
  - **Top bar (`46 px`, `window_drag: true`)**: macOS traffic-light clearance (or inline `Search or run` trigger on Linux/Windows) and the sidebar fold/hide toggle.
  - **Spaces list (`weight: 1`, `min: 90 px`)**: Heading shows `Spaces` with the `+` (`New space`) button. Each space displays its auto-discovered project favicon (`18×18` rounded `5 px` tile with an adaptive `1 px` hairline ring `#00000018` light / `#ffffff22` dark) when `Space marks` is set to `Project` (default), or falls back cleanly to a colored letter/emoji badge. Pinned spaces float to the top of their machine block with a subtle pin glyph.
  - **Agents list (`weight: 1`, `min: 90 px`)**: Heading shows a live compact summary (`Agents N · X need · Y done · Z run`), a bordered `Active N` filter pill (`20 px` height), and the sort menu button. In space-grouped mode, active space groups float above purely idle groups (separated by a `1 px` hairline divider, with crisp `foreground` headers for active spaces and `dim` headers for idle spaces) and members inside each space are also sorted by urgency (`blocked` > `done` > `working` > `idle`). Every space group header uses a uniform `14×14` rounded-`4` mark so titles align vertically, and child rows indent at `pl(14)` with a `1 px` vertical guide line (tinted on `blocked`/`done`, `border` otherwise). Non-focused `blocked`, `done`, and `working` rows show a muted `11 px` 1-line live terminal output preview directly under the agent title when meaningful text exists (generic spinner/`Thinking...` lines are filtered out).
  - **Sidebar footer (`32 px`)**: Machine switcher (`This computer` or remote host) and Settings button with update dot.
- **Main workspace (`work`):**
  - **Tab bar (`46 px`, `window_drag: true`)**: `sheet-tabs-plus` seamlessly joined to the active terminal surface, with `Files`, `Changes`, and `Repos` right-drawer toggles on the top right.
  - **Sheet container (`corners: [11, 11, 11, 11]`, `outside: chrome`, `veil: 0.15`)**:
    - **Pane headers (`32 px`, `program_background: true`)**: Program icon, title, `Zoomed` chip when zoomed, `folder · branch`, a `↓ Bottom` pill (`20 px` height) whenever scrolled up in history, live status indicator, and hover split/zoom/close buttons.
    - **Right drawer (`panel`, `368 px`, hidden by default)**: Stack containing shipped `files`, shipped `changes`, and `git-sweep` (`Repos`), all with `bare: true` so they share the Sheet's seamless background and `32 px` header rhythm.
- **Overlays:**
  - **Quick Picker (`Cmd+P`)**: Shows project favicons synced via `shared("space.icons")` next to space group headers.
  - **Inline Image Preview (`link-opener` split pane)**: Opens local `.png`/`.jpg`/`.webp`/`.gif`/`.svg` paths in a right split pane with `Open`, `Finder`, and `Close` actions.

## How it behaves

- **Agent statuses**:
  - `blocked`: Amber tinted pill (`Needs you`), floats its space group to the top, shows 1-line tail preview (prioritizing permission/confirmation prompts) in `blocked` tone, increments the macOS Dock badge.
  - `done`: Green tinted pill (`Done`), floats its space group above `working` and `idle`, shows 1-line summary of the agent's final output line, increments the macOS Dock badge.
  - `working`: Spinning ring (`spinner.svg`, `900 ms` native spin), floats above `idle`, shows a gently refreshed (every `15 s` while visible) 1-line live tail preview when not focused.
  - `idle`: Dimmed `6 px` hollow ring (`opacity: 0.55`), dimmed program icon (`opacity: 0.62`), compact single-line `27 px` row.
- **Clicks, hovers, and keys**:
  - Clicking an agent row focuses its pane (`pane.focus`). Hovering reveals its `Pin` button (`terminal.pin`) while showing its `⇧⌘1`–`⇧⌘5` shortcut hint and full `120`-character tail line in the tooltip.
  - Clicking `Active` toggles `shared("agents.activeOnly")`, hiding purely idle rows (with an inline `No active agents · Show all` reset if none are active).
  - Right-clicking a space opens the context menu with `Rename`, `Pin to top` / `Unpin`, `Set icon…` (native file picker), `Hide icon` / `Reset icon`, Git worktree actions, inline 6-swatch `Color` picker, and `Close`.
  - Clicking `↓ Bottom` in a pane header jumps the terminal viewport to the end (`terminal.scroll { to: "bottom" }`).
  - `Cmd+Click` (`Ctrl+Click` on Linux/Windows) on a local image path opens an inline right split preview; `Cmd+Click` on a code/text path (including `:line:col`) opens in Zed (falling back to Cursor, VS Code, or native opener).
  - Opening the right-hand `Repos` panel (from the top-right tab bar or `⇧⌘P` → `Git Sweep: Toggle Repos Panel`) runs a parallel on-demand `git status --porcelain=v1 -b` across all open spaces plus a 4-layer local dev server port scan (`lsof` + `ps`, scoped strictly to open local space `cwd`s, excluding ephemeral `>= 49152` and agent/IDE/LSP ports, deduplicating IPv4/IPv6). Clicking a running port opens `http://127.0.0.1:<port>` in the default browser; hovering reveals `Open` and graceful `Stop` (`SIGTERM`) actions (plus `Stop all` when 2+ ports are running). Clicking a repo jumps to its space while keeping `Repos` open; hovering reveals a `Diff` button that switches spaces and flips the right drawer directly to `Changes`; clicking `>` expands changed files inline.
  - Window title tracks `<active space> · <branch>` (`setWindowTitle`); macOS Dock badge tracks `blocked + done` count (`setBadge`).

## Built from

- **Layout (`layouts/sheet-plus.json`, `layouts/sheet-plus.svg`)**:
  - Cloned from `main` (`0.1.20`), `"title": "Sheet Plus"`, `"link_handlers": ["link-opener"]`, and `options` (`pane_gaps`, `sidebar_button`, `space_marks` defaulting to `"icon"`, `helpers`).
  - Root `row` → `sidebar` (`column`, `268 px`: `sidebar-top`, `sidebar-lists` [`spaces`, `agents`], `sidebar-footer` all using `sheet-side-plus`) + `work` (`column`: `tabs` [`sheet-tabs-plus`], `work-body` → `sheet` [`main` with `sheet-pane-plus` header, `panel` stack with bare `files`, `changes`, and `git-sweep`]).
- **Mods**:
  - `mods/sheet-tabs-plus/`: Cloned from `0.1.20` `sheet-tabs`; adds the `Repos` button next to `Files` and `Changes`, keeps `Repos` open across space switches, and registers `Git Sweep: Toggle Repos Panel` in Command Palette via `mod.json`'s `"palette"`.
  - `mods/sheet-side-plus/`: Cloned from `0.1.20` `sheet-side` with custom logic cleanly isolated in two modules for low-friction future Herdr upgrades:
    - `icons.js`: Project icon discovery (`.herdr-icon.*`, web favicons, Next.js `app/icon.*`, Tauri/Expo/desktop paths, pure-JS PNG-in-ICO extraction, macOS `/usr/bin/sips` conversion fallback), content-hashed cache under `~/.config/herdr-app/space-icons/`, overrides in `~/.config/herdr-app/space-icons.json`, `6 s` startup cache GC, and `iconTile()`.
    - `agent-ui.js`: `spaceGroupMark`, `cleanAgentTitle`, `statusBadge`, `orderSpaceGroups`, `agentsSummaryTitle`, `activeFilterPill`, `navShortcutHint`, `tailPreviewLine`, and `AgentTailCache` (event-driven `hc read` tail extractor tuned for Pi, Antigravity, Droid, Codex, and Claude Code).
    - `main.js`, `spaces.js`, `agents.js`, `menus.js`, `sidebar.js`, plus `eye-off.svg`, `image.svg`, `rotate-ccw.svg`.
  - `mods/sheet-pane-plus/`: Cloned from `0.1.20` `sheet-pane`; adds the `↓ Bottom` scrollback button (`arrow-down.svg`).
  - `mods/git-sweep/`: Standalone `bare: true` right-panel mod (`main.js`, `ports.js`, `mod.json`, `rotate-ccw.svg`, `external-link.svg`) matching native `Files`/`Changes` styling (`32 px` header, aligned `28 px` icon rail across `Running ports`, `Needs commit`, and `Clean`, hairline section dividers, inline expandable file lists).
  - `mods/link-opener/`: Standalone terminal link handler (`mod.json`, `link.js`, `main.js`) caching previewed images under `~/.config/herdr-app/link-preview/`.
  - `mods/picker-plus/`: Cloned from `picker`; reads `shared("space.icons")` for space headers.
- **Shipped mods used**: `files`, `changes`, `worktree`, `agents` (sort popup), `workspace-chrome` icons, `pane` icons.
- **Herdr APIs & programs called**: `spaces`, `agents`, `panes`, `terminals`, `machines`, `focused`, `layout`, `layoutOptions`, `keys`, `theme`, `settings`, `updates`, `window`, `checking`, `props`, `shared`, `setShared`, `run`, `openOverlay`, `closeOverlay`, `nextCommand`, `setAgentOrder`, `setBadge`, `setWindowTitle`, `pickFiles`, `notify`, `watchFolder`, `exec` (`git`, `/usr/bin/sips` on macOS, `open`, `zed`/`cursor`/`code`), and `hc` (`read`, `label`, `machine ls`).
- **Recommended keys (`keys.json`)**: `layout:sheet-plus` maps `cmd-p` → `mod.open:picker-plus`, `cmd-shift-1..5` → `agent.select:1..5`, `ctrl-shift-left/right` → `tab.move`, and `ctrl-alt-arrows` → `pane.resize` (`60 px`).

## Watch out

- **Herdr version**: Built for Herdr `0.1.20+` (uses `corners`, `program_background`, `bare: true` panels, `layoutOptions`, `panes()[i].scroll`, `link_handlers`, `mod.json` `palette`, `setBadge`, `setWindowTitle`).
- **Cache paths stay outside `mods/`**: Cached icons live in `~/.config/herdr-app/space-icons/` and cached preview images in `~/.config/herdr-app/link-preview/`. Writing inside `mods/` would trigger Herdr's hot-reload loop.
- **Popup async handoff**: Because closing a popup cancels async tasks in that copy, right-click icon actions (`Set icon…`, `Hide icon`, `Reset icon`) write `shared("spaces.iconAction")` and dispatch `run("sheet-side-plus.iconAction")` to the persistent sidebar copy's `nextCommand()` loop.
- **Non-macOS image conversion**: `.svg`, `.png`, `.jpg`, and PNG-embedded `.ico` icons work cross-platform; BMP `.ico`, `.webp`, and `.icns` conversion falls back to macOS `/usr/bin/sips` and gracefully skips on other platforms.
- **Editor jump order**: `link-opener/link.js` tries `/Applications/Zed.app/Contents/MacOS/cli`, `zed`, `cursor`, `code`, then returns `"pass"` for Herdr's native opener. Adjust the list in `openInEditor()` if you prefer another editor.
- **Tail preview parsing**: `extractTailLine()` strips TUI chrome for Pi, Antigravity, Droid, Codex, and Claude Code; other TUI agents still work via the horizontal-rule boundary heuristic, though custom footer strings may be added to `CHROME_LINE` in `agent-ui.js`.

## Done when

- `herdr-app check` passes with exit code `0` on all six mods: `sheet-tabs-plus`, `sheet-side-plus`, `sheet-pane-plus`, `picker-plus`, `git-sweep`, and `link-opener`.
- `herdr-app do layout.switch '{"name":"sheet-plus"}'` switches cleanly and `herdr-app status` reports `"layout": "sheet-plus"` and `"errors": []`.
- Spaces with project favicons display crisp `18×18` icons (and `Settings → Look → Space marks` toggles live between `Project`, `Color`, and `Letter`); right-clicking a space can pin it to top and set/hide/reset its icon.
- Agents panel groups spaces with aligned `14×14` marks and vertical guide lines, floats active groups above idle, displays 1-line live tail previews under non-focused `blocked`/`done`/`working` rows, and toggles idle visibility with `Active`.
- Clicking `Repos` next to `Files` and `Changes` (or `⇧⌘P` → `Git Sweep: Toggle Repos Panel`) opens the seamless right-hand `Repos` drawer listing uncommitted/unpushed repos with inline expandable file lists and hover `Diff` jumping directly into `Changes`.
- Scrolling up in a terminal reveals the `↓ Bottom` pill in the pane header; `Cmd+Click` on a local image opens a right split preview and on a source file opens in the editor.
