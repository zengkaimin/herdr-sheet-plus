# Main Icons

Herdr's default workspace layout upgraded with automatic project icons across the Spaces sidebar, the Agents list, and the quick-jump picker. Each local project space displays its own favicon or app icon as a crisp rounded square tile instead of a generic colored initial, falling back seamlessly to Herdr's colored letter or leading-emoji avatar when no project icon exists, with a right-click menu to pick, hide, or reset icons manually.

![Main Icons](preview.png)

## What you see

- **Left sidebar (`268px`, min `44px`, max `480px`, `chrome` background, `1px` `border` right divider):**
  - **Brand bar (`46px` tall, draggable window header, `76px` left inset on macOS for traffic lights):** `20×20` Herdr mark (`rounded(5)`), bold `13.5px` "Herdr" title, search trigger button (`26×26`, opens the quick picker), and sidebar collapse toggle (`26×26`).
  - **Spaces list (weight `1`, min `90px`):** `31px` header with `11.5px` muted "Spaces" label and `+` button (`26×26`). Each space row (`30px` tall, `28px` for nested git worktrees, `rounded(8)`, `selected` background when active, `hover` on pointer) shows:
    - An `18×18` rounded (`5px`) project icon tile on a `surface` backdrop with a `1px` inset hairline ring (`#00000018` in light themes, `#ffffff22` in dark themes) so light, dark, and transparent icons keep clean edges in every theme; or, when no icon is found (or hidden, or named with a leading emoji), Herdr's `18×18` colored avatar tile (`10.5px` bold white initial or emoji).
    - Nested git worktrees indent `22px` with a `13px` branch glyph instead of an avatar.
    - `13px` space name (`foreground`), followed by an optional `11.5px` muted git tail (`repo · branch`, omitting `main`/`master` and redundant names, plus `ansi2` `↑N` and `ansi1` `↓N` counts).
    - When narrowed below `160px`, spaces collapse into a `32px`-wide rail of `26px`-tall tiles showing the `18×18` project icon (or 1-based index when iconless) with a name tooltip and status mark (`●` or `·`).
  - **Agents list (weight `1`, min `90px`, `1px` `border` top divider):** `41px` header with `11.5px` "Agents" label and sort button (`Priority` or `Grouped by space`). Space group headers (`30px` tall, `11px` medium) show a `14×14` (`rounded(4)`) framed project icon before the space name. In `Priority` and `Pinned` views, rows show a `13×13` (`rounded(3.5)`) framed project icon before the space name.
  - **Footer (`69px` tall, `1px` `border` top divider):** `28px` rows for `Settings` (with a `6px` `accent` dot when an update is ready) and `Add machine`.
- **Main work area (right column, `canvas` background):**
  - **Tab bar (`42px` tall, draggable window header):** Shipped tab pills with `+` launcher menu and `Files` / `Changes` panel toggles.
  - **Workspace body (`8px` padding, `8px` gap):** Active tab panes as `10px`-radius cards (`background` fill, `1px` `border`, `1px` `accent` focus border, `8px` split gap, `30px` top pane header, `14px`/`12px` terminal padding), beside an optional right-side `Files` / `Changes` stack (`368px`, min `280px`, max `900px`, hidden by default).
  - **Status bar (`28px` tall):** Shipped machine, branch, agent count, and command-palette hint strip.
- **Quick-jump picker (`Cmd+P` or brand bar search button, `640px` wide, up to `80%` window height, top-anchored popup):** Filter input and space/tab/agent rows where every space group header displays its `18×18` framed project icon (falling back to the colored letter avatar).
- **Theme & typography:** Inherits the user's `settings.json` look (fonts, sizes, light/dark themes, and theme picker overrides) with no hardcoded theme in the layout.

## How it behaves

- **Agent statuses:**
  - `working`: spinning `12px` ring in `working` color (animated natively via `.spin(900)`).
  - `blocked`: `Needs you` pill (`18px` tall, `rounded(5)`, `blocked` tint background and semibold text) in grouped rows, or compact `14×14` `!` badge in priority rows and folded space headers; `●` in `blocked` color on collapsed space rail cells.
  - `done`: solid `7px` dot in `done` color; `●` in `done` color on collapsed space rail cells.
  - `idle`: `7px` hollow ring (`1.5px` border in `idle` color); `·` on collapsed space rail cells.
- **Automatic icon discovery & live updates:**
  - Discovers local project icons from each space's live folder (first terminal's `cwd`) and git repository root (`--show-toplevel`) at startup, within `250ms` of creating a space or `cd`ing to another directory, and every `60s` while the window is active.
  - Checks `.herdr-icon.{svg,png,webp,ico}`, common web favicon/app-icon paths (`public/favicon.svg`, `apps/web/public/favicon.svg`, `apps/web/public/brand/favicon.svg`, Next.js `app/icon.*`, `public/favicon.png`, `public/apple-touch-icon.png`, `static/`, `assets/`), desktop/mobile paths (`src-tauri/icons/`, `apps/native/assets/images/`, `build/`, `resources/`), and `.webp`/`.ico` fallbacks.
  - Deprioritizes SVGs that rely on `<style>` or `currentColor` (such as `prefers-color-scheme` favicons) behind crisp sibling PNGs when available.
  - Spaces without an icon, remote spaces, or spaces manually renamed with a leading emoji keep Herdr's colored letter/emoji badge.
- **Clicks, menus, drag & keys:**
  - Left-clicking a space selects it; dragging a space vertically reorders it within its machine (`2px` `accent` drop indicator line).
  - Right-clicking a space opens a `200px` context popup (`↑`/`↓`, `Enter`, `Esc`) with `Rename` (showing bound shortcut), `Set icon…` (opens the OS file picker, caches/converts the image, and saves the override to `space-icons.json`), `Hide icon` (when an auto-detected icon is shown) or `Reset icon` (when a manual override or hide is active), git worktree actions (`New worktree`, `Open worktree`, `Remove worktree`), and `Close`.
  - Clicking an agent row focuses its pane (`pane.focus`); hovering reveals a pin/unpin button (`terminal.pin`); clicking a space group header in Agents folds or unfolds it.
  - `Cmd+P` (in `layout:main-icons`) and the sidebar magnifying-glass button open `picker-icons`; typing filters spaces, tabs, and agents; `Enter` selects, `Esc` closes.
  - Clicking the sidebar toggle collapses/expands the sidebar between its saved width (`268px` default) and `76px` on macOS (`44px` on Linux/Windows).

## Built from

- **Layout tree (`layouts/main-icons.json`, preview `layouts/main-icons.svg`):**
  - `root` (`row`, `titlebar: "none"`, `traffic_lights: [12, 16]`, `background: "canvas"`, `terminal_padding: [14, 12]`, `divider: 1px border`):
    - `sidebar` (`column`, `268px`, min `44`, max `480`, `background: "chrome"`, `resizable: false`):
      - `brand` (`block`, `46px`, `window_drag: true`, `mod: "workspace-chrome-icons"`)
      - `sidebar-lists` (`column`):
        - `spaces` (`block`, weight `1`, min `90`, `mod: "spaces-icons"`)
        - `agents` (`block`, weight `1`, min `90`, `mod: "agents-icons"`)
      - `sidebar-footer` (`block`, `69px`, `mod: "workspace-chrome-icons"`, `props: { "footer": true }`)
    - `work` (`column`, `resizable: false`):
      - `tabs` (`block`, `42px`, `window_drag: true`, `mod: "tabs"`)
      - `work-body` (`row`, `padding: 8`, `gap: 8`):
        - `main` (`block`, `tab: "active"`, framed panes with `mod: "pane"`, `height: 30`, `position: "top"`, `reveal: "always"`, `lone: true`, `radius: 10`, `gap: 8`)
        - `panel` (`column`, `368px`, min `280`, max `900`, `hidden: true`) → `panel-body` (`stack`, active `"files"`) → `files` (`mod: "files"`), `changes` (`mod: "changes"`)
      - `status` (`block`, `28px`, `mod: "workspace-status"`)
- **Personal mods (`mods/`):**
  - `spaces-icons`: Sidebar view (default `props`) and space right-click popup (`props: { spaceMenu, hasOverride, hasAutoIcon }`). Uses `spaces`, `machines`, `panes`, `run`, `openOverlay`, `closeOverlay`, `props`, `keys`, `settings`, `pickFiles`, `nextCommand`, `notify`, `exec`, `hc`, `theme`, `shared`, `setShared`, `watchFolder`, `window`, `layout`, `appHome`, `home`, `checking`, plus `fs/promises` (`exists`, `mkdir`, `readFile`, `writeFile`, `readdir`, `unlink`). Publishes `{ [spaceId]: iconRelPath }` to `shared("space.icons")` and persists directory mappings in `localStorage` (`spaces.icons.v1`). Runs `git` (`rev-parse`, `symbolic-ref`, `rev-list`) for repo/worktree state, `hc machine ls --json` for remote machines, and macOS `/usr/bin/sips -s format png -Z 128` as a fallback converter for BMP-based `.ico`, `.webp`, `.icns`, or external picked images (embedded PNG frames inside `.ico` are extracted directly in JS without spawning processes). Runs a one-shot garbage collector `6s` after startup to delete unreferenced files from `~/.config/herdr-app/space-icons/`.
  - `agents-icons`: Agents list (default `props`) and sort popup (`props: { sortMenu: true }`). Reads `shared("space.icons")` to draw `14×14` space icons in group headers and `13×13` space icons on priority/pinned rows.
  - `picker-icons`: Quick-jump popup overlay (`mod.json` overlay `640×0.8`, `at: "top"`, `offset: 40`). Reads `shared("space.icons")` to draw `18×18` space icons in space group headers.
  - `workspace-chrome-icons`: Brand bar (default `props`) and sidebar footer (`props: { footer: true }`). Same as shipped `workspace-chrome`, with the search button running `mod.open { name: "picker-icons" }`.
- **Shipped mods used unchanged:** `tabs`, `pane`, `files`, `changes`, `workspace-status`, `worktree`, `machine-add`, and `workspace-chrome` icons referenced by `spaces-icons`/`agents-icons`.
- **Keybinding (`keys.json`):** Adds `"layout:main-icons": { "cmd-p": "mod.open:picker-icons" }` (replace `cmd-p` with `ctrl-p` on Linux/Windows if preferred).
- **Art:** `layouts/main-icons.svg`, minimalist `1.75`-stroke menu glyphs `mods/spaces-icons/{image,eye-off,rotate-ccw}.svg`, and `mods/workspace-chrome-icons/*.svg`.

## Watch out

- **Never cache icons inside `mods/`:** Writing files under `mods/<name>/` triggers Herdr's mod hot-reload watcher and causes reload loops. Cache icons outside `mods/` in `~/.config/herdr-app/space-icons/<content-hash>.<ext>`, which `gpui-kit`'s `image()` resolves directly relative to `appHome()`.
- **Do not run `pickFiles()` inside a closing popup:** Calling `closeOverlay()` cancels pending async tasks on that popup copy. The `spaceMenu` popup closes itself immediately, writes the request to `shared("spaces.iconAction")`, and fires `run("spaces-icons.iconAction")`; the persistent sidebar copy handles `nextCommand()` and owns the `pickFiles()` and file-write task. (Also note `localStorage` is scoped by `(mod, props)`, so popup and sidebar copies do not share `localStorage`.)
- **Adaptive `<style>` / `currentColor` SVGs:** Static image rasterization ignores browser `@media (prefers-color-scheme)` rules and can render `currentColor` as black. Inspect SVG text and prefer a crisp sibling PNG (`apple-touch-icon.png`, `favicon.png`) whenever `<style>` or `currentColor` is present.
- **Guard side effects during `herdr-app check`:** `init()` executes during checks; return early on `if (checking()) return;` before starting timers, `hc`, `exec`, or filesystem reads/writes.
- **Platform & scope limits:** `fs/promises` reads only inside `$HOME` (remote SSH spaces and folders outside `$HOME` do not auto-scan, though manual overrides in `space-icons.json` work). Files over `4 MiB` are skipped. Pure-JS PNG extraction from `.ico` works on all platforms; `/usr/bin/sips` conversion for classic BMP `.ico`/`.webp`/`.icns` is macOS-only and gracefully returns `null` on Linux/Windows.

## Done when

- `herdr-app check` passes with zero errors and zero warnings on all four mods (`spaces-icons`, `agents-icons`, `picker-icons`, `workspace-chrome-icons`).
- Switching to `main-icons` (`herdr-app do layout.switch '{"name":"main-icons"}'`) reports `"layout": "main-icons"` and `"errors": []` in `herdr-app status`.
- Opening a space in a project with `public/favicon.svg`, `public/apple-touch-icon.png`, or `public/favicon.ico` displays its `18×18` framed icon tile in the Spaces sidebar within a second and populates `shared("space.icons")`.
- Opening a space without a project icon (or renamed with a leading emoji) renders Herdr's colored initial/emoji badge.
- Right-clicking a space opens the menu with `Rename`, `Set icon…`, `Hide icon` (or `Reset icon`), worktree items (in git repos), and `Close`; choosing an image via `Set icon…` updates the sidebar immediately and persists to `~/.config/herdr-app/space-icons.json`, and `Reset icon` restores the default.
- Pressing `Cmd+P` or clicking the sidebar search icon opens `picker-icons` with matching project icons on space group headers, and `agents-icons` shows project icons on space group headers and priority rows.
- Narrowing the sidebar below `160px` shows the `18×18` project icons in the compact rail with tooltips.
