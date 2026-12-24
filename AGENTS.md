# Mockup Hub — agent instructions (v3)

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
| **Project** | One named design effort, e.g. "Notelimits UI Redesign December". May name an app source folder (`app.path`) for the baseline. Status `active`, `done`, or `archived`. |
| **Group** | A tab inside the project, e.g. Sidebar, Settings Modal, Main Editor. |
| **Generation** | One batch of mockups produced from one iteration plan. Oldest → newest. |
| **Mockup** | One HTML variant in a generation, with a sidecar JSON. |
| **Iteration** | An `iterations/NNN.json` work order describing what to generate next. Immutable once a mockup is registered against it. |
| **Baseline** | An optional `gen-000/current.html` per group: an agent-made replica of the app as it is today. A reference only; never latest, picked, or queued. |
| **Rule** | A standing constraint the human wrote (project-wide or per group). Every iteration carries them. |
| **Keep** | A label the human put on a feature of a mockup ("filter button placement"), optionally pinned to a spot. |
| **Implementation queue** | Groups the human has closed and queued with a chosen final mockup. `kind: "implementation"` prompts hand those files to the implementation phase. |

A group is **active**, **hibernated** (hidden temporarily), or **queued for
implementation** (closed with a chosen final mockup).

There is **no AI self-rating**. No goals, confidence, rationale, or
calibration. The human's verdict (`reject`, `maybe`, `strong`), feedback,
keeps, and picks are the only judgements. v3 replaced 1–5★ ratings with
verdicts; old ratings were migrated (1–2 → reject, 3 → maybe, 4–5 → strong) and
the original is kept as `legacyStars`.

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
   Optional: `--app-path "<app source folder>"` (asks for a baseline per group)
   and `--variants <n>` (default 4). This writes `project.json`,
   `iterations/000.json`, the project MD, and prints the initial prompt.
3. Read `iterations/000.json` (the printed prompt names the absolute path).
   If a group has `baseline.required`, first write the current-app replica to
   `baseline.file` and register it with `registration.baselineCommand`. Then
   write `variantCount` standalone HTML mockups into each group's `targetDir`.
4. Register each file with `add`, then `scan`.
5. The human gives verdicts, leaves (optionally pinned) feedback, tags keeps,
   adds rules, picks winners, pins the reference to compare against, and may
   choose **Send to implementation** in the plan on the right. That closes the
   group and records its final mockup.
6. The human picks a suggested round (or sets one up) and clicks **Create and
   copy prompt**. The plan becomes the prompt view; **Back to the plan** returns.
7. If the JSON is an iteration (`kind: "iterate"` or `"project-fresh"`), generate
   **only** for groups with data, using each group's mode. Register and scan.
   Repeat.
8. If the JSON is an implementation prompt (`kind: "implementation"`), use the
   queued mockup files as the final visual spec and implement them in the app.
   Do not generate new mockups and do not modify the queued files.

Never give verdicts, annotate, tag keeps, write rules, set fidelity or project
status, pin a reference, pick a winner, hibernate, queue, or promote on the human's behalf.

## File layout

```text
projects/
  notelimits-ui-redesign-december/
    project.json                 # identity + group list (canonical)
    Notelimits UI Redesign December.md
    iterations/
      000.json                   # initial project prompt
      001.json                   # first review iteration (immutable once used)
    assets/                      # shared data, logos, fixtures for every mockup
    groups/
      sidebar/
        gen-000/
          current.html           # optional baseline: replica of today's app
          current.json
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
  Put shared assets in `assets/` (each group entry gives `assetsRelative`,
  e.g. `../../../assets/`), not copied into every generation.
- Don't leave stray files in `groups/` or a group folder, and don't make
  folders other than `gen-NNN`. Scan reports these as project warnings
  (stray file, odd folder, HTML without sidecar, bad sidecar, generation
  mismatch); it never fixes them.
- **Every mockup HTML needs a sidecar JSON with the same basename.** HTML without
  a sidecar is ignored.
- `iterations/NNN.json` is immutable once a mockup has been registered against
  it. Until then the human can save again: an identical plan returns the same
  file, a changed plan rewrites the same `NNN.json`. Always re-read the JSON
  the prompt names; the target folders and generation do not change on a
  rewrite. Implementation iterations are deduplicated, never rewritten.
- `project.json` is canonical for identity, the group list, `status`, `app`,
  `rules`, and each group's `fidelity`. `state.json` is canonical for
  verdicts, feedback, keeps, winners, references, hibernation, and iteration
  pointers.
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
  "status": "active",
  "app": { "path": "D:\\coding\\notelimits" },
  "rules": [
    { "id": "rule_…", "text": "No gradients.", "groupId": null, "createdAt": "..." }
  ],
  "groups": [
    { "id": "sidebar", "name": "Sidebar", "order": 0, "fidelity": "keep-function", "createdAt": "..." },
    { "id": "settings-modal", "name": "Settings Modal", "order": 1, "createdAt": "..." }
  ]
}
```

The project slug/folder is stable. Renaming the project renames the MD file but
not the folder. Agents never edit `status`, `app`, `rules`, or `fidelity`;
the hub writes them.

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
  "changes": ["Moved filters right of search", "Removed the footer"],
  "createdAt": "..."
}
```

- `changes` lists what this variant changed versus its base or sources, one
  short item each. The hub shows them with the notes while comparing. Pass them with
  `add --changes "a|b"`.
- A baseline sidecar has `"generation": 0`, `"mode": "baseline"`,
  `"baseline": true`, and variant `current`. `add --baseline` writes it.
- `project` is required in practice; `group`/`generation` fall back to the folder
  names; `variant` falls back to the filename; `mode` falls back to `initial`
  (generation 1) or `fresh`.
- Do **not** write `goalScores`, `aiConfidence`, `aiRationale`, `page`, or
  `round`; those are legacy fields and are ignored.
- `notes` explains the variant. It shows in the hub and the MD.
- The hub preserves human decisions (winner/hidden) across rescans.

## Iteration JSON contract

Each prompt save writes `projects/<slug>/iterations/<NNN>.json`
(`schema: "mockup-hub/iteration@2"`). The prompt is thin: it points at the JSON
and tells you to read the contract. The JSON is the work order.

Key fields:

- `kind`: `initial`, `iterate`, `project-fresh`, or `implementation`.
- `summary.withData`: groups you may iterate.
- `summary.withoutData`: groups you must not regenerate.
- `summary.queued`: groups closed and queued for implementation. Do not generate
  for these.
- `groups[]`: per group
  - `mode`: `initial`, `evolve`, `revise`, `ratings`, `combine`, `sources`,
    `fresh`, `queue`, or `skip`
  - `hasData`: only true groups may be generated
  - `targetGeneration`, `currentGeneration`, `targetDir`
  - `variantCount`: how many variants to write. Write exactly this many.
  - `changeBudget` `{ id, meaning }`: `1-element`, `1-2`, `3-5`, `restyle`
    (layout locked), or `free`. Each variant stays within it.
  - `fidelity` `{ id, meaning }` versus the baseline/current app:
    `keep-layout` (same structure and positions; restyle only),
    `keep-function` (every control and behaviour stays; layout may change), or
    `free`.
  - `ideas[]` `{ variant, idea }` (optional): what the human wants each variant
    to be, in order. Follow them. `idea: null` means that variant is your choice.
  - `variety` (when there are no `ideas`): how the variants differ is up to you;
    make them clearly different from each other.
  - `rules[]`: project rules plus this group's rules. Every variant must follow
    them. Top-level `rules[]` holds the project-wide ones.
  - `base` for `evolve`/`revise`/`combine` (id, variant, file, verdict,
    messages). `implicitBase: true` means the latest generation had a single
    mockup and no pick, so that mockup is the base.
  - `suggestedVariant` for `revise` (e.g. `Ar2`)
  - `ratings` for `ratings` (each id, file, verdict, messages, and
    `winner: true` on the picked one)
  - `keeps[]` for `combine` (mockupId, variant, generation, file, label, pin?)
  - `sources[]` for `sources` (id, groupId, groupName, variant, generation,
    file, verdict, messages, keeps), from any group or generation
  - `references[]` (any mode): other groups' winners or queued mockups (groupId,
    groupName, mockupId, file) to stay consistent with
  - `baseline`: `{ required: true, file, targetDir, variant, instructions }`
    when a replica of the current app is wanted, otherwise `{ id, file }` of the
    existing baseline as reference
  - `assetsRelative`: the path from `targetDir` to the shared `assets/`
  - `queued` for `queue` (chosen final mockup id, variant, file, verdict)
  - `notes` from the dialog
  - `currentMockups` (id, variant, verdict, hidden) for context
- `messages[]` are objects `{ text, pin? }`. A `pin` is
  `{ x, y, w?, h?, selector, snippet, viewport }`: document coordinates in the
  mockup at that viewport (`desktop`/`mobile`), plus a short CSS selector and
  the text near the spot. `w`/`h` mean a region. Use them to find exactly
  what the feedback is about.
- `implementation[]` for `kind: "implementation"`: the queued groups with absolute
  mockup files, stars, notes, and queued time.
- `files`: absolute project/iteration/MD/AGENTS/skill/assets paths
- `project.app`: `{ path }` of the app source, when set
- `registration.command` and `registration.sidecar`: the exact registration
  template; `registration.baselineCommand` when a baseline is requested

### Mode semantics

- **`initial`** — first generation for each group. Generate 3–4 variants per
  group into its `targetDir`.
- **`baseline`** — not a plan mode; it marks a `gen-000` replica. When a group
  has `baseline.required`, read the app source at `project.app.path` and write
  a faithful replica of the CURRENT UI for that group (same layout, copy,
  controls, colours; no redesign) to `baseline.file`, then register it with
  `registration.baselineCommand` before generating variants.
- **`evolve`** — read `base.file`. Keep its structure; change only what the notes
  and verdicts justify.
- **`revise`** — a quick fix. Copy `base.file`, apply only the fix in the notes,
  and change nothing else. Usually one variant, named `suggestedVariant`.
- **`ratings`** — use every entry in `ratings` as context (the id is kept for
  compatibility; entries carry verdicts). There is no single base. Keep what was
  `strong`, fix or drop what was `reject`, and explore new directions.
- **`combine`** — merge every feature in `keeps[]` into one design, starting
  from `base` when there is one. Each keep names the file and, often, a pin.
- **`sources`** — build from the explicit `sources[]` mockups, which may come
  from other groups (a fork or merge). Combine what their verdicts, messages,
  and keeps say worked.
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
  --changes "Tightened the totals row|Moved the filter to the header" `
  --agent "claude-code/<model>"
```

- Always pass `--changes` with what the variant changed (pipe-separated).
- For a baseline use `--baseline --variant current` with the file in the
  group's `gen-000`. It is only accepted when the latest iteration asks for a
  baseline for that group.
- `add` reports how many of the requested `variantCount` are registered.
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
`project.json`. `sourceMockupIds` is filled from `ratings`, `sources`, or
`keeps` as the mode requires.

## Generated prompt (thin)

```text
MOCKUP ITERATION 1 — Notelimits UI Redesign December
Kind: iterate

Read this JSON first:
D:\...\iterations\001.json

Contract:
<hub>\AGENTS.md
~/.claude/skills/mockup-hub/SKILL.md

Rules (must follow):
- No gradients.

Groups with iteration data (iterate these):
1. Sidebar — mode evolve — 5 variants — 1 element each — fidelity keep-layout
   How each variant gets there is up to you. Make them clearly different from each other.
2. Settings Modal — mode ratings — 4 variants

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
                          [--app-path <folder>] [--variants <n>]
node cli.mjs project list [--all]          # archived projects hidden unless --all
node cli.mjs project show --project <id>   # status, app, rules, warnings
node cli.mjs project status --project <id> --set active|done|archived   # human only
node cli.mjs project group add --project <id> --name "<group>" [--sources "mk_a,mk_b"]

node cli.mjs add --project <id> --group <group> --iteration <n> --variant <A>
                 --file <path> [--notes "..."] [--changes "a|b"] [--agent "..."]
                 [--baseline] [--mode evolve|revise|ratings|combine|sources|fresh]
                 [--parent <mockupId>]

node cli.mjs prompt --project <id> [--json]
```

`brief` was removed; use `prompt`. `project status` and `project group add` are
for the human; agents don't run them unless asked.

## HTTP API

All JSON, localhost only.

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/state` | projects, groups, generations, mockups, reviews, prompts |
| GET | `/api/projects` | project list for the project index |
| POST | `/api/projects` | create `{name, groups, initialPrompt, id?}` |
| PATCH | `/api/projects/:id` | update `{name?, status?, appPath?}` |
| POST | `/api/projects/:id/groups` | add `{name, sourceMockupIds?}` (fork/merge seeds) |
| POST | `/api/projects/:id/groups/:groupId/fidelity` | set `{fidelity}` |
| POST | `/api/projects/:id/groups/:groupId/reference` | pin `{mockupId}` as the design to compare against; null clears it |
| POST | `/api/projects/:id/rules` | add `{text, groupId?}` |
| DELETE | `/api/projects/:id/rules/:ruleId` | remove a rule |
| POST | `/api/projects/:id/groups/:groupId/hibernate` | hide a tab |
| POST | `/api/projects/:id/groups/:groupId/restore` | restore a tab |
| POST | `/api/projects/:id/groups/:groupId/queue` | queue `{mockupId}` as the final version |
| POST | `/api/projects/:id/groups/:groupId/unqueue` | reopen a queued group |
| POST | `/api/mockups/:id/verdict` | set `{verdict}` reject/maybe/strong/null |
| POST | `/api/mockups/:id/rating` | legacy: `{stars}` 1–5, mapped to a verdict |
| POST | `/api/mockups/:id/feedback` | append `{text, pin?}` |
| POST | `/api/mockups/:id/keep` | add `{label, pin?}` |
| DELETE | `/api/mockups/:id/keep/:keepId` | remove a keep |
| POST | `/api/mockups/:id/pick` | pick the latest-generation winner |
| POST | `/api/mockups/:id/unpick` | clear the winner |
| POST | `/api/projects/:id/iterations` | save an iteration plan + prompt (can queue groups); overwrites an unconsumed one |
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
- Don't pick winners, set verdicts, write feedback, keeps, or rules, change
  fidelity or project status, queue, or unqueue as the human.
- Honour each group's `variantCount`, `changeBudget`, `fidelity`, and
  `rules`. If you can't (e.g. a rule conflicts with the notes), say so in the
  variant's `--notes` and in chat instead of silently ignoring it.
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
- Reviews become verdicts (with `legacyStars`) + timestamped feedback; old page reviews attach to the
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
- No live agent chat; the comment box is an append-only feedback log.
- No deleting projects/groups in v1 (hibernate only).
- Pick is latest-generation only. Keeps and fork/merge `sources` can point at
  any generation or group; they are references, not branches.
- Pins carry coordinates and a selector, not a screenshot crop.
- The hub does not evaluate pixels and does not run LLMs.
