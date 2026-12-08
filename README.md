# Mockup Hub

A local review hub for AI-generated UI mockups.

A coding agent (Claude Code, Codex, etc.) writes standalone HTML mockups into a
project folder. You open the hub in your browser to compare them side by side,
rate them 1–5★, leave feedback and pick winners. The hub then writes a short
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
3. You review in the hub: star ratings, feedback, a winner for each group.
4. Click **Generate prompt** and paste it into the agent's chat. The prompt
   points to an `iterations/NNN.json` file that tells the agent exactly what to
   generate next.
5. Repeat. When a group is done, choose **Queue for implementation**. The
   implementation prompt hands the chosen mockups to the agent as the final
   spec.

[AGENTS.md](AGENTS.md) is the full contract for agents: file layout, sidecar
schema, iteration JSON, CLI and HTTP API. Point your agent at it.

## CLI reference

```text
node cli.mjs scan                       rescan projects and reconcile state
node cli.mjs list                       list projects
node cli.mjs open                       open the hub in a browser
node cli.mjs project create --name "<name>" [--groups "A,B"] [--prompt "<text>"]
node cli.mjs project list
node cli.mjs project show --project <id>
node cli.mjs project group add --project <id> --name "<group>"
node cli.mjs add --project <id> --group <group> --iteration <n> --variant <A>
                 --file <path> [--notes "..."] [--agent "..."]
node cli.mjs prompt --project <id> [--json]
```

## Where data lives

| Path | Contents |
|---|---|
| `projects/` | Your projects, mockups and iteration files |
| `data/state.json` | Ratings, feedback, winners and hub state (managed by the hub) |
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
