# Mockup Hub — agent instructions (v2)

A local, file-based review loop for UI work. The hub does not call a model,
scores nothing, and deploys nothing. Agents generate mockups; the human reviews
them in the hub and copies a thin prompt back into chat.

- Hub: `<hub>` (the folder containing this file; use its absolute path in commands)
- URL: `http://localhost:4320`
- No build step, no dependencies, no cloud, no auth. Node 18+ (tested on 24).
- Runtime state: `data/state.json` (do not hand-edit)
- Audit: `data/events.jsonl` (append-only)
- Projects: `projects/<slug>/` (hub-owned)
- Config: `hub.config.json` (`{ title, port }` after migration)

## Mental model

```
Project  →  Group  →  Generation  →  Mockup
```

| Term | Meaning |
|---|---|
| **Project** | One named design effort, e.g. "Notelimits UI Redesign December". Not tied to an app folder. |
| **Group** | A tab inside the project, e.g. Sidebar, Settings Modal, Main Editor. |
| **Generation** | One batch of mockups produced from one iteration plan. Oldest → newest. |
| **Mockup** | One HTML variant in a generation, with a sidecar JSON. |
| **Iteration** | An immutable `iterations/NNN.json` describing what to generate next. |
| **Implementation queue** | Groups the human has closed and queued with a chosen final mockup. `kind: "implementation"` prompts hand those files to the implementation phase. |

A group is **active**, **hibernated** (hidden temporarily), or **queued for
implementation** (closed with a chosen final mockup).

There is **no AI self-rating** in v2. No goals, confidence, rationale, or
calibration. The human's 1–5★ rating and feedback are the only scores.

The project Markdown file is a generated mirror of state. Hand edits are
overwritten.

## Run it

```powershell
node "<hub>\cli.mjs" start
node "<hub>\cli.mjs" start --project <projectId>
node "<hub>\cli.mjs" stop
node "<hub>\cli.mjs" serve
```

`start` starts/reconnects the background hub and opens the site. It does not
sync an app folder. Use `serve` for the foreground server and `--no-open` to
skip the browser.

On Windows the server also adds a tray icon (tooltip `<title> - localhost:<port>`)
with **Open Mockup Hub**, **Open data folder**, and **Quit Mockup Hub**; a left
click opens the site. Quit shuts the server down gracefully.
Set `MOCKUP_HUB_TRAY=0` to run without the tray (for headless or test runs).

Processes: `start` launches `server.mjs` hidden (`Start-Process -WindowStyle
Hidden`), and the server launches `lib/tray.ps1` the same way (`lib/tray.mjs`).
Neither has a window. The tray is deliberately not a direct child: a direct child
dies with a killed server and leaves a dead icon, and `detached: true`
PowerShell exits before running the script. The tray watches the server PID and
removes its own icon within a second of the server ending, however it ends.
`data/hub.pid` holds the server PID and `data/hub.tray.pid` the tray PID.
`stop` kills the server, waits for the tray to close itself (kills it after 3 s
if not), and removes both files; PIDs that are not running, or that belong to
another program, are left alone and the files are removed. The tray is not
promoted out of the Windows "^" overflow on purpose.

## Normal loop

1. The human asks for a mockup project.
2. You suggest 4–8 group ideas from the prompt and ask the human to pick with a
   multi-select checkbox question (Claude Code: `AskUserQuestion`,
   `multiSelect: true`). Use only the selected groups. This happens for every
   new prompt (a new project or a `project-fresh` start-over), not for regular
   iterations. Then you create it:
   ```powershell
   node "<hub>\cli.mjs" project create `
     --name "Notelimits UI Redesign December" `
     --groups "Sidebar,Settings Modal,Main Editor" `
     --prompt "<the user prompt>"
   ```
   This writes `project.json`, `iterations/000.json`, the project MD, and prints
   the initial prompt.
3. Read `iterations/000.json` (the printed prompt names the absolute path).
   Write 3–4 standalone HTML mockups into each group's `targetDir`.
4. Register each file with `add`, then `scan`.
5. The human rates, leaves feedback, picks winners, and may choose **Queue for
   implementation** for a group in the right-hand settings panel. Queuing closes
   the group and records its final mockup.
6. The human clicks **Generate prompt**. The settings panel becomes the prompt
   view; **Return to settings** toggles back.
7. If the JSON is an iteration (`kind: "iterate"` or `"project-fresh"`), generate
   **only** for groups with data, using each group's mode. Register and scan.
   Repeat.
8. If the JSON is an implementation prompt (`kind: "implementation"`), use the
   queued mockup files as the final visual spec and implement them in the app.
   Do not generate new mockups and do not modify the queued files.

Never rate, annotate, pick a winner, hibernate, queue, or promote on the human's behalf.

## File layout

```text
projects/
  notelimits-ui-redesign-december/
    project.json                 # identity + group list (canonical)
    Notelimits UI Redesign December.md
    iterations/
      000.json                   # initial project prompt
      001.json                   # first review iteration (immutable)
    groups/
      sidebar/
        gen-001/
          A.html
          A.json
          B.html
          B.json
        gen-002/
      settings-modal/
      main-editor/
```

Rules:

- Only files under a project root are served (`/projects/<slug>/...`).
- Mockup assets live inside the project root and are referenced relatively.
- **Every mockup HTML needs a sidecar JSON with the same basename.** HTML without
  a sidecar is ignored.
- `iterations/NNN.json` is immutable once written. A new dialog save writes a new
  file.
- `project.json` is canonical for identity and the group list. `state.json` is
  canonical for reviews, feedback, winners, hibernation, and iteration pointers.
  Scan reconciles both directions.
- Use a new variant name within a generation (`A`, `B`, `C`, `D`…). Re-adding the
  same project/group/generation/variant updates that mockup.
- Write files completely (write temp + rename is best).

## `project.json`

```json
{
  "schema": "mockup-hub/project@1",
  "id": "notelimits-ui-redesign-december",
  "name": "Notelimits UI Redesign December",
  "createdAt": "2026-12-04T19:00:00.000Z",
  "initialPrompt": "Using my Mockup App, redesign the sidebar, settings modal, and main editor.",
  "groups": [
    { "id": "sidebar", "name": "Sidebar", "order": 0, "createdAt": "..." },
    { "id": "settings-modal", "name": "Settings Modal", "order": 1, "createdAt": "..." }
  ]
}
```

The project slug/folder is stable. Renaming the project renames the MD file but
not the folder.

## Sidecar schema (v2)

```json
{
  "schema": "mockup-hub/mockup@1",
  "project": "notelimits-ui-redesign-december",
  "group": "sidebar",
  "iteration": 1,
  "generation": 2,
  "variant": "A",
  "mode": "evolve",
  "parentMockupId": "mk_...",
  "sourceMockupIds": ["mk_..."],
  "title": "Sidebar · iteration 1 A",
  "agent": "claude-code/<model>",
  "notes": "Why this variant exists",
  "createdAt": "..."
}
```

- `project` is required in practice; `group`/`generation` fall back to the folder
  names; `variant` falls back to the filename; `mode` falls back to `initial`
  (generation 1) or `fresh`.
- Do **not** write `goalScores`, `aiConfidence`, `aiRationale`, `page`, or
  `round`; those are legacy fields and are ignored.
- `notes` explains the variant. It shows in the hub and the MD.
- The hub preserves human decisions (winner/hidden) across rescans.

## Iteration JSON contract

Each prompt save writes `projects/<slug>/iterations/<NNN>.json`. The prompt is
thin: it points at the JSON and tells you to read the contract. The JSON is the
work order.

Key fields:

- `kind`: `initial`, `iterate`, `project-fresh`, or `implementation`.
- `summary.withData`: groups you may iterate.
- `summary.withoutData`: groups you must not regenerate.
- `summary.queued`: groups closed and queued for implementation. Do not generate
  for these.
- `groups[]`: per group
  - `mode`: `evolve`, `ratings`, `fresh`, `initial`, `queue`, or `skip`
  - `hasData`: only true groups may be generated
  - `targetGeneration`, `currentGeneration`, `targetDir`
  - `base` for `evolve` (winner: id, file, stars, messages)
  - `ratings` for `ratings` (each id, file, stars, messages)
  - `queued` for `queue` (chosen final mockup id, variant, file, stars)
  - `notes` from the dialog
  - `currentMockups` (id, variant, stars, hidden) for context
- `implementation[]` for `kind: "implementation"`: the queued groups with absolute
  mockup files, stars, notes, and queued time.
- `files`: absolute project/iteration/MD/AGENTS/skill paths
- `registration.command` and `registration.sidecar`: the exact registration
  template

### Mode semantics

- **`initial`** — first generation for each group. Generate 3–4 variants per
  group into its `targetDir`.
- **`evolve`** — read `base.file`. Keep its structure; change only what the notes
  and ratings justify.
- **`ratings`** — use every entry in `ratings` as context. There is no single
  base. Keep strengths, fix weaknesses, and explore new directions.
- **`fresh`** — no base. Generate new directions from the project prompt and the
  notes.
- **`project-fresh`** — a start-over prompt. First suggest groups (current ones
  plus new ideas from `projectNote`) and let the human pick with a multi-select
  question. Generate a fresh generation for each selected group using
  `projectNote`; `add` auto-creates selected new groups. Skip unselected groups;
  never delete or hibernate them.
- **`queue`** — the human chose this mockup as the final version for a group. The
  group is now closed and queued for implementation. Do **not** generate for it.
- **`implementation`** — the whole project is at the implementation handoff. Use
  the queued mockup files as the final visual spec. Do not generate new mockups
  and do not modify the queued files.
- **`skip` / `hasData: false`** — do not generate for that group. The prompt names
  it explicitly. The hub may still show its history.

Read the base/source HTML files before generating. Do not modify them.

## Registration

`add` reads the latest iteration JSON for the project, finds the group, and writes
the sidecar with the correct `generation`, `mode`, `parentMockupId`, and
`sourceMockupIds`. You supply the file and variant.

```powershell
node "<hub>\cli.mjs" add `
  --project notelimits-ui-redesign-december `
  --group sidebar `
  --iteration 1 `
  --variant A `
  --file "<hub>\projects\notelimits-ui-redesign-december\groups\sidebar\gen-002\A.html" `
  --notes "Keeps the winner's structure; tightens the totals row." `
  --agent "claude-code/<model>"
```

- The file must live inside the project root.
- `--mode` and `--parent` are optional overrides; normally the iteration JSON
  supplies them.
- Do not register new mockups for groups in `summary.queued` or
  `summary.withoutData`.
- `add` triggers a scan when the hub is running; otherwise run
  `node cli.mjs scan` afterwards.
- Do not pass `--goals`, `--confidence`, `--rationale`, `--page`, `--round`, or
  `--app`; they no longer exist.

For `project-fresh` additions, `add` may auto-create a group that is not yet in
`project.json`.

## Generated prompt (thin)

```text
MOCKUP ITERATION 1 — Notelimits UI Redesign December
Kind: iterate

Read this JSON first:
D:\...\iterations\001.json

Contract:
<hub>\AGENTS.md
~/.claude/skills/mockup-hub/SKILL.md

Groups with iteration data (iterate these):
1. Sidebar — mode evolve
2. Settings Modal — mode ratings

Groups queued for implementation (do NOT generate mockups):
3. Main Editor — queued C

Groups with no comments or reviews (do NOT iterate):
4. Command Palette

All group notes, ratings, base files, source mockups, target folders, and the exact registration command are in the JSON.
Follow the mode for each group with data. Do not generate for groups queued for implementation or listed with no data. Do not change human ratings, notes, or queued selections.
Register with the command template in the JSON, then run `node "<hub>\cli.mjs" scan`.
```

For `project-fresh` the prompt says to let the human pick groups first, generate
a fresh generation for each selected group, use `projectNote` as the direction,
and not to delete or hibernate groups.

For `implementation` the prompt points at `implementation[]`, which contains the
absolute queued mockup files. Implement those final versions in the app; do not
generate new mockups and do not edit the queued files.

## CLI

```text
node cli.mjs start [--project <id>] [--no-open]
node cli.mjs stop
node cli.mjs serve
node cli.mjs scan
node cli.mjs list
node cli.mjs open
node cli.mjs migrate [--from-legacy]

node cli.mjs project create --name "<name>" [--id <slug>] [--groups "A,B,C"]
                          [--prompt "<text>" | --prompt-file <path>]
node cli.mjs project list
node cli.mjs project show --project <id>
node cli.mjs project group add --project <id> --name "<group>"

node cli.mjs add --project <id> --group <group> --iteration <n> --variant <A>
                 --file <path> [--notes "..."] [--agent "..."]
                 [--mode evolve|ratings|fresh] [--parent <mockupId>]

node cli.mjs prompt --project <id> [--json]
```

`brief` was removed; use `prompt`.

## HTTP API

All JSON, localhost only.

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/state` | projects, groups, generations, mockups, reviews, prompts |
| GET | `/api/projects` | project list for the project index |
| POST | `/api/projects` | create `{name, groups, initialPrompt, id?}` |
| PATCH | `/api/projects/:id` | rename `{name}` |
| POST | `/api/projects/:id/groups` | add `{name}` |
| POST | `/api/projects/:id/groups/:groupId/hibernate` | hide a tab |
| POST | `/api/projects/:id/groups/:groupId/restore` | restore a tab |
| POST | `/api/projects/:id/groups/:groupId/queue` | queue `{mockupId}` as the final version |
| POST | `/api/projects/:id/groups/:groupId/unqueue` | reopen a queued group |
| POST | `/api/mockups/:id/rating` | set `{stars}` 1–5 |
| POST | `/api/mockups/:id/feedback` | append `{text}` |
| POST | `/api/mockups/:id/pick` | pick the latest-generation winner |
| POST | `/api/projects/:id/iterations` | save an iteration plan + prompt (can queue groups) |
| POST | `/api/projects/:id/implementation` | generate an implementation prompt from the queue |
| GET | `/api/projects/:id/iteration-prompt` | latest prompt + summary |
| POST | `/api/scan` | rescan projects and reconcile state |
| POST | `/api/migrate` | re-run the legacy import |
| GET | `/projects/:slug/*` | serve project mockups/assets (path-safe) |

## Data rules for agents

- **Never** hand-edit `data/state.json` or `data/events.jsonl` while the hub runs.
  Use the CLI/API.
- Don't rename a mockup's project/group/generation/variant to "move" it; create a
  new one. If a file or its sidecar is deleted, the next scan removes it.
- Don't create empty generations by hand; `scan` creates them from registered
  files.
- Don't pick winners, write stars, write feedback, queue, or unqueue as the human.
- Don't regenerate a group listed in `summary.withoutData` or
  `summary.queued`.
- Don't delete or hibernate groups from an iteration. Hibernation is a human
  decision in the hub.
- Don't promote or deploy. A picked winner is a recorded decision, not a deploy.
- The hub does not call an LLM. If a prompt is missing, run
  `node cli.mjs prompt --project <id>`.

## Migration

On first start, a legacy `data/state.json` (v1) is imported once:

- Backups: `data/state.legacy.json`, `hub.config.legacy.json`.
- Each app becomes a project, each page a group, each round a generation.
- Mockup files are copied into the project tree; sidecars are rewritten without
  AI fields.
- Reviews become stars + timestamped feedback; old page reviews attach to the
  group's winner/latest mockup as `[imported page review]`.
- Old base statuses become generation winners; siblings are hidden.
- Old app folders and legacy state are left untouched.
- `hub.config.json` is reduced to `{ title, port }`.

`node cli.mjs migrate` re-runs/refreshes the import from the legacy backup.

## Limits / non-goals

- Local, single-user, no auth. Do not expose port 4320 beyond localhost.
- Mockup HTML is trusted local content: it is served same-origin and is not
  sanitized or isolated. Only point the hub at directories you trust.
- One hub process per data directory. Writes are atomic.
- No live agent chat; the preview toolbox is an append-only feedback log.
- No deleting projects/groups in v1 (hibernate only).
- No branching from older generations; Pick is latest-generation only.
- The hub does not evaluate pixels and does not run LLMs.
