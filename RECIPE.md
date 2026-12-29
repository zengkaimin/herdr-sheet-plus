# Sheet Plus

Sheet Plus adapts Herdr’s native Sheet layout for resuming work across machines, reviewing changes and finding development servers. The layout was cloned from Herdr 0.1.20 and tested on macOS with Herdr 0.1.21.

![Illustration of Sheet Plus showing task names, compact idle agents and the Repos drawer](preview.png)

The illustration uses sample projects and tasks. Actual names, icons and terminal output come from your workspaces.

## Install or update

1. Back up your personal Herdr mods, layout and `keys.json` under `~/.config/herdr-app/`. Herdr reloads changes while running.
2. Copy the six folders in `mods/` into Herdr’s `mods/` directory. Include each folder’s JS, SVG and JSON files. Leave the shipped mods in place.
3. Copy `layouts/sheet-plus.json` and `layouts/sheet-plus.svg` into Herdr’s `layouts/` directory.
4. Merge **only** `layout:sheet-plus` from `keys.json` into the existing key map. Check for custom bindings before updating. Select Sheet Plus with the layout switcher.

The layout uses the shipped Files and Changes panels, agent sorting popup, worktree actions and workspace icons. The optional PNG margin adjustment uses `ffmpeg` when available. Cached assets live in `space-icons/` and `link-preview/` under the app home, outside the watched mod folders.

## Find and resume work

| macOS keys | Action |
| --- | --- |
| `⌘P` | Find a pane by project, task, branch, program or `@machine` |
| `⇧⌘P` | Open the command palette, including Git Sweep and the three navigation actions below |
| `⌥⌘1` | Next waiting agent |
| `⌥⌘2` | Next finished agent |
| `⌥⌘0` | Return to the previous live pane, including across tabs and spaces |
| `⇧⌘1` through `⇧⌘5` | Select by current agent navigation order |
| `⌃⇧←` / `⌃⇧→` | Move a tab |
| `⌃⌥` + arrow | Resize a pane in 60 px steps |

**Search.** Enter words in any order, for example `@studio acme nav` or `@local api`. An exact machine alias takes priority over partial matches. If that machine is offline, the picker says so. Each group identifies its machine, even when the project name matches a local one. Results target individual panes, with the current workspace and recent panes first. The selection follows the same pane when results reorder. If it disappears, choose another with the arrow keys. Enter does nothing without a selected result. Clear the query to see new-tab and new-space actions. Use arrows and Enter to navigate, Esc to cancel. `Ctrl+D` requests closing the selected tab, including its other panes.

**Task labels.** Agents, Tabs, pane headers and Picker share task naming rules. The close button replaces the tab icon on hover. The right edge stays free for status marks. Pane and custom tab names take precedence over program titles. Useful live titles, named terminals and an explicit `task` label can supply a task description. If a CLI reports only its name and project, the fallback uses the branch or program with a tab number or terminal ID. Hover an agent and click the pencil to edit its task name in place. The cursor starts at the end of the current name. Pressing Enter without changes keeps automatic naming intact. Enter saves edits, Esc or clicking outside the row cancels, and clearing the field then pressing Enter restores the automatic title. This names only the Herdr pane. The project and the agent’s own session name stay unchanged. F2 or double-clicking a tab names the whole tab. In Pi an explicit session name can also supply the title if the terminal reports it. The layout does not infer task names from private chat logs.

**Sidebar.** Spaces and Agents start at 55% and 45% of the list area. Drag the divider to adjust. Pinned projects stay above the separator. Teal, green and gold dots indicate Waiting, Done and Working. Spaces with the same name show a distinct custom tab name or branch when available. Otherwise they keep their original names. Agents and Picker follow the same rule.

**Agents** shows waiting, finished and running tasks together. Pinned agents stay at the top. In workspace order, projects needing input come first among the remaining projects, followed by unseen completions and ongoing work. Click a row to focus its pane. A project with multiple live tasks has one heading. Herdr marks a completion idle when you view it.

**Other sessions** collects idle sessions by workspace, including older sessions from busy projects. The current session and pinned tasks remain visible. The history section remembers whether you left it open. Click a single session directly or expand a project to choose a session. Priority sorting keeps the Idle group. Agent shortcuts address visible rows before folded sessions.

**Active** counts Working, Done and Waiting agents. Its tooltip breaks down the total. Selecting it filters the list while retaining the current and pinned agents and parents of busy helpers. Focus changes can reveal the new selection. Background status changes no longer force the scrollbar to the top.

Waiting and Done rows can show an unfocused terminal excerpt. A named task can appear beneath its project name. Hover fetches the tail on demand, with a ten-second cache. Hover also reveals Rename and Pin in the time slot. Hover a helper to inspect its type and terminal details. Helpers that need input expand automatically. The sort menu switches between workspace and priority grouping.

**Project identity.** Right-click a Space for pinning, color, icon and worktree actions. Settings → Look → Space marks controls project icons, letters or color marks across the layout. Checkouts on the same machine share a default mark and color. Worktrees keep their own identity. A manual icon override can take priority. On macOS, `sips` converts supported image formats. PNG tiles with substantial transparent margins can be cropped and padded in the cache without editing the source image.

## Work across machines

[See the dark theme with two sample projects named Acme](preview-remote.png). The teal project runs on `studio`. The gold project runs on this computer.

- Use the machine menu at the foot of the sidebar to return to the last available pane on a machine. Switching machines restores the destination space’s saved drawer. The icon and name in the footer follow your selection.
- Click a status count in a machine heading to cycle through those agents on that machine. The Agents heading offers Waiting and Done shortcuts when space permits. Disconnected tasks drop out of live counts and search. An offline heading opens machine settings. Last-seen details last for the current session.
- Right-click an agent to show its changes, see its running services, copy its folder or start an installed agent in that folder on the same machine. The menu also keeps the original pane actions. **Running services** leaves your current terminal in place. Use **‹ Repos** to return to all projects.
- If Herdr detects a rebuilt core, **Re-pair** asks for confirmation before it forgets the previous connection. Login and logout warnings appear only when reported by the core.

## Review repositories and running sites

Open **Repos** next to Files and Changes. Click a repo to switch spaces and keep the drawer visible. If multiple spaces point to the same checkout, the current one takes priority, followed by the most recent live pane. Each machine reports results as they arrive. Reopening the drawer, changing the available checkouts or pressing refresh starts a scan. The time shows the last completed full scan. No background polling or `git fetch` runs in Repos. Ahead and behind counts use the upstream refs on the machine that owns the checkout.

| Section | Meaning |
| --- | --- |
| Changes | Tracked changes or untracked files. `M` counts tracked changes, `+` counts untracked files. Arrows indicate additional sync work. |
| Sync | No file changes, but the checkout is ahead, behind, detached or missing its upstream. |
| Clean | No detected changes or pending sync work. Folded by default. |
| Scan failed | Hover for the Git or service discovery error. **Retry** reruns that check. Ordinary non-repository folders are skipped. |

Agent completions stay in the sidebar. Repos groups Git results by machine and checkout, so another conversation round adds no extra row.

Expand a repo to see its first 12 changed files. Click a file to inspect staged and unstaged changes separately. Use **J** / **K** or **→** / **←** to move through the full list. **Esc** returns to Repos. The preview shows up to 1,500 lines and 2,000 characters per line. Copy the relative path or the full diff when it fits within one million characters. Refresh the file after another agent changes it. **Diff** and **All changes** open Herdr’s native Changes panel.

**Services** are grouped by machine. On macOS and Linux, `lsof` and `ps` identify recognized server entry points. Custom launchers can be absent. A task includes services in its own directory or the same verified Git checkout. Right-click or use **•••** to copy an address, locate the project or check a reachable address. **Check** makes an HTTP HEAD request from this computer with `curl`. It displays the response status without following redirects.

- **Local** rows open their HTTP loopback address. A `*` marks a wildcard bind. On a recognized Mac mini this also offers `http://macmini.sgponte:<port>` for copying.
- **Remote** services are read-only. A wildcard listener with a direct `*.sgponte` or `macmini` target offers a Ponte address. Other rows show details. A remote loopback address belongs to that machine. Neither a wildcard bind nor a suggested address proves reachability through DNS, host allowlists, authentication or firewalls.
- Hover for **Stop** on eligible local services. Batch stop lists the affected servers for confirmation. Before sending SIGTERM the mod checks folder ownership, PID, start time, command and bindings again. It excludes ambiguous or shared listeners, verifies port release and reports any failure. There is no forced kill.

## Inspect terminal output

- Click **Bottom** when scrolled into history. Compact pane headers use the arrow alone. Hover for pane actions. On narrow panes use the normal split shortcuts `⌘D` and `⇧⌘D`.
- Cmd-click a supported local code path, including `:line:column`, to open Zed, then Cursor or VS Code if available. Unhandled links fall through to Herdr.
- Cmd-click a supported code path on a connected Unix machine for a read-only viewer. Use an absolute path, a relative path such as `src/main.ts:12:4`, or `~/`. Source stays in the viewer. The limit is 1 MiB of UTF-8 text. Remote SVG opens as source.
- Cmd-click a supported image to open a right split. Remote PNG, JPEG, GIF and WebP snapshots up to 5 MiB use the existing core connection and require `sh`, `wc` and `base64` on the remote. The snapshot is cached on this computer. Other screens sharing the layout must open the original link themselves.
- Further images reuse an unpinned preview on the same tab. **Keep** preserves a snapshot for comparison, including when the same path is regenerated. An unchanged snapshot focuses its existing preview. macOS provides **Fit** and **1:1** when pixel dimensions are available. Esc closes the focused preview. Use the pane header for older panes without local identity metadata.

## Development and verification

Herdr limits relative imports to a single mod. Edit `mods/sheet-side-plus/tasks.js` and `mods/sheet-side-plus/marks.js` as the sources of shared behavior. Run `node scripts/sync-modules.mjs` after changes and include the generated copies. No package install is needed for the tests on Node 22. The Flexoki checks use installed Herdr themes. The PNG check uses `ffmpeg`.

```sh
node scripts/sync-modules.mjs --check
node --test tests/*.test.mjs
for mod in mods/*; do herdr-app check "$PWD/$mod" || exit 1; done
herdr-app status
```

`herdr-app check` covers initial rendering only. For live acceptance, inspect a split tab, a long bilingual title, search hits and misses, the Other sessions disclosure, same-checkout navigation, a non-first changed file, and image preview reuse. Use disposable services for process tests. Check for errors again after interactions. The repo tests simulate process control and never send real signals. They exercise Git worktrees and image transfer with temporary files. For multi-machine acceptance, verify identical project names on two machines, an offline and reconnected core, scoped services, a late image request and a preview viewed from a second screen.
