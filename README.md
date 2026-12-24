# Mockup Hub

A local review hub for AI-generated UI mockups.

A coding agent (Claude Code, Codex, etc.) writes standalone HTML mockups into a
project folder. You open the hub in your browser to compare them side by side,
mark them reject, maybe or strong, leave feedback and pick winners. The hub then writes a short
prompt for the next round, which you paste back into the agent's chat. When a
design is final, you queue it for implementation.

The hub never calls a model, never scores anything itself and never deploys.
It runs on your machine with no build step, no dependencies and no accounts.

## Requirements

- Node.js 18 or later (tested on 24)
- Windows, macOS or Linux. On Windows the hub also adds a tray icon.

## Quick start

```sh
git clone <this repo> mockup-hub
cd mockup-hub
node cli.mjs start
```

This starts the hub in the background and opens `http://localhost:4320`.

| Command | What it does |
|---|---|
| `node cli.mjs start [--project <id>] [--no-open]` | Start the hub in the background (or reconnect to it) and open it |
| `node cli.mjs serve` | Run the server in the foreground |
| `node cli.mjs stop` | Stop the background hub |

## How it works

```
Project  →  Group  →  Generation  →  Mockup
```

- A **project** is one design effort, such as "Settings redesign".
- A **group** is one part of that effort, such as Sidebar or Settings Modal. Each
  group is a tab in the hub.
- A **generation** is one batch of mockups for a group.
- A **mockup** is one HTML file plus a JSON sidecar with the same name.

A typical loop:

1. Create a project:
   ```sh
   node cli.mjs project create --name "Settings redesign" \
     --groups "Sidebar,Settings Modal" --prompt "Redesign the settings area"
   ```
   This writes `projects/<slug>/` and prints the first prompt for your agent.
2. The agent writes HTML mockups into each group's folder and registers them
   with `node cli.mjs add ...`.
3. You review in the hub: verdicts, feedback, a winner for each group.
4. Choose what comes next in the plan on the right, click **Create and copy
   prompt**, and paste it into the agent's chat. The prompt
   points to an `iterations/NNN.json` file that tells the agent exactly what to
   generate next.
5. Repeat. When a group is done, choose **Send to implementation**. The
   implementation prompt hands the chosen mockups to the agent as the final
   spec.

## Review tools

- **Verdicts.** Reject, maybe or strong on each mockup. While comparing, press
  1, 2 or 3 (press again to clear). Press `?` for all shortcuts.
- **Reference.** One pinned design per group that everything is compared with.
  It stays pinned when new generations arrive. While comparing, press Space to
  show the reference in the design's place and again to hide it. Both stay
  loaded, so you can click around in either. Over a card, hold Space.
- **Suggested next rounds.** "What next?" offers up to three complete rounds
  based on your verdicts, comments and keeps, with the note already drafted. These
  are plain rules, not a model. "Set it up myself" gives you every option.
- **What you'll see next.** Optional and off by default. Turn it on to plan
  one idea per design. Leave one blank, or leave the switch off, and the agent
  decides.
- **Plan controls.** For each group, choose how many variants to make, how much
  each may change (from one element up to free) and how close to stay to the
  current app (keep layout, keep function or free).
- **Current-app baseline.** Give a project its app folder (`--app-path`) and
  the agent first makes a replica of today's UI for each group. You can use it
  as the reference.
- **Rules.** Standing constraints, for the whole project or one group, sent
  with every iteration. Turn any feedback line into a rule.
- **Pins.** Press A while comparing, then click a spot or drag a region. The
  next feedback you send is tied to that spot, with a CSS selector, so the agent
  knows exactly what you mean.
- **Keeps and combine.** Press K to tag a feature you like on any mockup. The
  "Combine kept features" start asks the agent to merge them into one design.
- **Quick fix.** One small change to the winner, made as a single revision
  (A, then Ar2, Ar3...). A generation with one mockup counts as its own base,
  so you don't need to pick it.
- **Compare.** Press C to compare a whole generation with the reference: side by
  side, all at once, or full size with a fade. Scroll and zoom stay in sync.
  "Choose designs" mixes designs from any generation.
- **Fork and merge.** Start a new group from selected mockups, or merge
  several groups' winners into a new one.
- **Change lists.** Each variant lists what it changed, shown with its notes
  while comparing.
- **Project status.** Active, done or archived. The index filters by status.
  Generating an implementation prompt marks a project done.
- **Hygiene warnings.** Stray files, odd folders and HTML without a sidecar are
  flagged in the hub and in `project show`.
- **Saving the plan again** before the agent has registered anything updates
  the same iteration file instead of creating a new one.

[AGENTS.md](AGENTS.md) is the full contract for agents: file layout, sidecar
schema, iteration JSON, CLI and HTTP API. Point your agent at it.

## CLI reference

```text
node cli.mjs scan                       rescan projects and reconcile state
node cli.mjs list                       list projects
node cli.mjs open                       open the hub in a browser
node cli.mjs project create --name "<name>" [--groups "A,B"] [--prompt "<text>"]
                          [--app-path <folder>] [--variants <n>]
node cli.mjs project list [--all]
node cli.mjs project show --project <id>
node cli.mjs project status --project <id> --set active|done|archived
node cli.mjs project group add --project <id> --name "<group>" [--sources "mk_a,mk_b"]
node cli.mjs add --project <id> --group <group> --iteration <n> --variant <A>
                 --file <path> [--notes "..."] [--changes "a|b"] [--baseline]
                 [--agent "..."]
node cli.mjs prompt --project <id> [--json]
```

## Where data lives

| Path | Contents |
|---|---|
| `projects/` | Your projects, mockups, shared `assets/` and iteration files |
| `data/state.json` | Verdicts, feedback, keeps, winners and hub state (managed by the hub) |
| `data/events.jsonl` | Append-only activity log |
| `hub.config.json` | `{ "title", "port" }` |

`projects/` and `data/` are gitignored, so your design work stays out of this
repository.

## Security

The hub is built for one person on one machine.

- It listens on `127.0.0.1` only and has no authentication. Do not expose
  port 4320 to a network.
- Mockup HTML is served as-is from the same origin as the hub and is not
  sanitized. Only review mockups you trust.

## Tests

```sh
npm test
```

## License

[MIT](LICENSE)
