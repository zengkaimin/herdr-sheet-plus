# Sheet Plus

A calm, high-efficiency upgrade to Herdr `0.1.20`'s Sheet (`main`) layout built for running multiple repositories and coding agents in parallel. It preserves the seamless native Sheet aesthetic while adding automatic project favicons and pinned spaces, an active-first Agents panel with live 1-line terminal tail previews and hover Peek, an on-demand `Git Sweep` dialog for uncommitted and unpushed repos, a `↓ Bottom` scrollback pill in pane headers, and `Cmd+Click` inline image preview plus direct editor jump.

![Sheet Plus](preview.png)

## What you see

- **Left sidebar (`268 px` default, foldable to `44 px` / `76 px` rail or hidden via Settings → Look):**
  - **Top bar (`46 px`, `window_drag: true`)**: macOS traffic-light clearance (or inline `Search or run` trigger on Linux/Windows) and the sidebar fold/hide toggle.
  - **Spaces list (`weight: 1`, `min: 90 px`)**: Heading shows `Spaces` with two `26×26` icon buttons on the right — `Git Sweep` (`git-compare.svg`) and `New space` (`+`). Each space displays its auto-discovered project favicon (`18×18` rounded `5 px` tile with an adaptive `1 px` hairline ring `#00000018` light / `#ffffff22` dark) when `Space marks` is set to `Project` (default), or falls back cleanly to a colored letter/emoji badge. Pinned spaces float to the top of their machine block with a subtle pin glyph.
  - **Agents list (`weight: 1`, `min: 90 px`)**: Heading shows a live compact summary (`Agents N · X need · Y done · Z run`), an `Active` filter pill (`20 px` height), and the sort menu button. In space-grouped mode, every space group header uses a uniform `14×14` rounded-`4` mark so group titles align vertically, and child rows indent at `pl(14)` with a `1 px` `border` vertical guide line aligned to the mark center (`24 px` group headers, `27 px` compact rows). Non-focused `blocked`, `done`, and `working` rows show a muted `11 px` 1-line live terminal output preview directly under the agent title.
  - **Sidebar footer (`32 px`)**: Machine switcher (`This computer` or remote host) and Settings button with update dot.
- **Main workspace (`work`):**
  - **Tab bar (`46 px`, `window_drag: true`)**: Shipped `sheet-tabs` seamlessly joined to the active terminal surface, with `Files` and `Changes` panel toggles.
  - **Sheet container (`corners: [11, 11, 11, 11]`, `outside: chrome`, `veil: 0.15`)**:
    - **Pane headers (`32 px`, `program_background: true`)**: Program icon, title, `Zoomed` chip when zoomed, `folder · branch`, a `↓ Bottom` pill (`20 px` height) whenever scrolled up in history, live status indicator, and hover split/zoom/close buttons.
    - **Right drawer (`panel`, `368 px`, hidden by default)**: Shipped `files` and `changes` mods with `bare: true`.
- **Overlays:**
  - **Git Sweep (`580×460` dialog)**: Triggered from the Spaces heading button or Command Palette (`⇧⌘P` → `Git Sweep: Uncommitted & Unpushed Repos`). Lists dirty/unpushed repos first with project icons, branch tags, `M` / `+` / `↑` / `↓` badges, expandable changed-file previews, one-click `Diff` (switches space + opens Changes), and a collapsible `Clean & pushed` section.
  - **Quick Picker (`Cmd+P`)**: Shows project favicons synced via `shared("space.icons")` next to space group headers.
  - **Inline Image Preview (`link-opener` split pane)**: Opens local `.png`/`.jpg`/`.webp`/`.gif`/`.svg` paths in a right split pane with `Open`, `Finder`, and `Close` actions.

## How it behaves

- **Agent statuses**:
  - `blocked`: Amber tinted pill (`Needs you`), floats its space group to the top, shows 1-line tail preview (prioritizing permission/confirmation prompts) in `blocked` tone, increments the macOS Dock badge.
  - `done`: Green tinted pill (`Done`), floats its space group above `working` and `idle`, shows 1-line summary of the agent's final output line, increments the macOS Dock badge.
  - `working`: Spinning ring (`spinner.svg`, `900 ms` native spin), floats above `idle`, shows a gently refreshed (every `15 s` while visible) 1-line live tail preview when not focused.
  - `idle`: Dimmed `6 px` hollow ring (`opacity: 0.55`), dimmed program icon (`opacity: 0.62`), compact single-line `27 px` row.
- **Clicks, hovers, and keys**:
  - Clicking an agent row focuses its pane (`pane.focus`). Hovering reveals its `⇧⌘1`–`⇧⌘5` shortcut hint, a `Peek` button (`terminal.peek` without switching spaces/tabs), and a `Pin` button (`terminal.pin`), while populating the tooltip with the full `120`-character tail line.
  - Clicking `Active` toggles `shared("agents.activeOnly")`, hiding purely idle rows (with an inline `No active agents · Show all` reset if none are active).
  - Right-clicking a space opens the context menu with `Rename`, `Pin to top` / `Unpin`, `Set icon…` (native file picker), `Hide icon` / `Reset icon`, Git worktree actions, inline 6-swatch `Color` picker, and `Close`.
  - Clicking `↓ Bottom` in a pane header jumps the terminal viewport to the end (`terminal.scroll { to: "bottom" }`).
  - `Cmd+Click` (`Ctrl+Click` on Linux/Windows) on a local image path opens an inline right split preview; `Cmd+Click` on a code/text path (including `:line:col`) opens in Zed (falling back to Cursor, VS Code, or native opener).
  - Opening `Git Sweep` runs a parallel on-demand `git status --porcelain=v1 -b` across all open spaces (zero background polling when closed). Clicking a repo jumps to its space; clicking `Diff` jumps and opens the `changes` panel; clicking `>` expands changed files.
  - Window title tracks `<active space> · <branch>` (`setWindowTitle`); macOS Dock badge tracks `blocked + done` count (`setBadge`).

## Built from

- **Layout (`layouts/sheet-plus.json`, `layouts/sheet-plus.svg`)**:
  - Cloned from `main` (`0.1.20`), `"title": "Sheet Plus"`, `"link_handlers": ["link-opener"]`, and `options` (`pane_gaps`, `sidebar_button`, `space_marks` defaulting to `"icon"`, `helpers`).
  - Root `row` → `sidebar` (`column`, `268 px`: `sidebar-top`, `sidebar-lists` [`spaces`, `agents`], `sidebar-footer` all using `sheet-side-plus`) + `work` (`column`: `tabs` [`sheet-tabs`], `work-body` → `sheet` [`main` with `sheet-pane-plus` header, `panel` stack with bare `files` and `changes`]).
- **Mods**:
  - `mods/sheet-side-plus/`: Cloned from `0.1.20` `sheet-side` with custom logic cleanly isolated in two modules for low-friction future Herdr upgrades:
    - `icons.js`: Project icon discovery (`.herdr-icon.*`, web favicons, Next.js `app/icon.*`, Tauri/Expo/desktop paths, pure-JS PNG-in-ICO extraction, macOS `/usr/bin/sips` conversion fallback), content-hashed cache under `~/.config/herdr-app/space-icons/`, overrides in `~/.config/herdr-app/space-icons.json`, `6 s` startup cache GC, and `iconTile()`.
    - `agent-ui.js`: `spaceGroupMark`, `cleanAgentTitle`, `statusBadge`, `orderSpaceGroups`, `agentsSummaryTitle`, `activeFilterPill`, `navShortcutHint`, `peekButton`, `tailPreviewLine`, and `AgentTailCache` (event-driven `hc read` tail extractor tuned for Pi, Antigravity, Droid, Codex, and Claude Code).
    - `main.js`, `spaces.js`, `agents.js`, `menus.js`, `sidebar.js`, plus `eye.svg`, `eye-off.svg`, `image.svg`, `rotate-ccw.svg`.
  - `mods/sheet-pane-plus/`: Cloned from `0.1.20` `sheet-pane`; adds the `↓ Bottom` scrollback button (`arrow-down.svg`).
  - `mods/git-sweep/`: Standalone on-demand dialog (`main.js`, `mod.json`, `rotate-ccw.svg`) registered in Command Palette via `mod.json`'s `"palette"`.
  - `mods/link-opener/`: Standalone terminal link handler (`mod.json`, `link.js`, `main.js`) caching previewed images under `~/.config/herdr-app/link-preview/`.
  - `mods/picker-plus/`: Cloned from `picker`; reads `shared("space.icons")` for space headers.
- **Shipped mods used**: `sheet-tabs`, `files`, `changes`, `worktree`, `agents` (sort popup), `workspace-chrome` icons, `pane` icons.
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

- `herdr-app check` passes with exit code `0` on all five mods: `sheet-side-plus`, `sheet-pane-plus`, `picker-plus`, `git-sweep`, and `link-opener`.
- `herdr-app do layout.switch '{"name":"sheet-plus"}'` switches cleanly and `herdr-app status` reports `"layout": "sheet-plus"` and `"errors": []`.
- Spaces with project favicons display crisp `18×18` icons (and `Settings → Look → Space marks` toggles live between `Project`, `Color`, and `Letter`); right-clicking a space can pin it to top and set/hide/reset its icon.
- Agents panel groups spaces with aligned `14×14` marks and vertical guide lines, floats active groups above idle, displays 1-line live tail previews under non-focused `blocked`/`done`/`working` rows, peeks terminals on hover without switching spaces, and toggles idle visibility with `Active`.
- Opening `Git Sweep` (from the Spaces header icon or `⇧⌘P`) lists uncommitted/unpushed repos with expandable file lists and opens the `Changes` panel when clicking `Diff`.
- Scrolling up in a terminal reveals the `↓ Bottom` pill in the pane header; `Cmd+Click` on a local image opens a right split preview and on a source file opens in the editor.
