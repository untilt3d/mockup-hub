#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const rootDir = path.dirname(fileURLToPath(import.meta.url));
const configPath = path.join(rootDir, "hub.config.json");
const dataDir = path.join(rootDir, "data");
const projectsDir = path.join(rootDir, "projects");
const pidPath = path.join(dataDir, "hub.pid");
const trayPidPath = path.join(dataDir, "hub.tray.pid");

function readConfig() {
  if (!fs.existsSync(configPath)) return { title: "Mockup Hub", port: 4320 };
  try {
    const cfg = JSON.parse(fs.readFileSync(configPath, "utf8"));
    return { title: cfg.title || "Mockup Hub", port: Number(cfg.port) || 4320 };
  } catch {
    return { title: "Mockup Hub", port: 4320 };
  }
}

function baseUrl() {
  return `http://127.0.0.1:${readConfig().port}`;
}

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith("--")) {
        args[key] = next;
        i++;
      } else {
        args[key] = true;
      }
    } else {
      args._.push(a);
    }
  }
  return args;
}

function slugify(value, fallback = "project") {
  const out = String(value ?? "")
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return out || fallback;
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + ".tmp-" + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n");
  fs.renameSync(tmp, file);
}

function relFromRoot(abs) {
  return path.relative(rootDir, abs).split(path.sep).join("/");
}

async function api(pathname, options = {}) {
  const url = baseUrl() + pathname;
  let res;
  try {
    res = await fetch(url, {
      ...options,
      headers: { "Content-Type": "application/json", ...(options.headers || {}) },
    });
  } catch {
    throw new Error(`hub is not reachable at ${url} — start it with: node cli.mjs start`);
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

async function localStore() {
  const { createStore } = await import("./lib/store.mjs");
  return createStore(rootDir);
}

async function isHubUp(port = readConfig().port) {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/health`, {
      signal: AbortSignal.timeout(1200),
    });
    if (!res.ok) return false;
    const data = await res.json().catch(() => ({}));
    return Boolean(data.ok);
  } catch {
    return false;
  }
}

async function waitForHub(port, timeoutMs = 12000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (await isHubUp(port)) return true;
    await new Promise((r) => setTimeout(r, 250));
  }
  return false;
}

function startBackgroundHub() {
  fs.mkdirSync(dataDir, { recursive: true });
  try { fs.rmSync(pidPath, { force: true }); } catch {}

  if (process.platform === "win32") {
    const q = (s) => `'${String(s).replace(/'/g, "''")}'`;
    const serverArg = `'"${path.join(rootDir, "server.mjs")}"'`;
    const script =
      `Start-Process -FilePath ${q(process.execPath)} ` +
      `-ArgumentList @(${serverArg}) ` +
      `-WorkingDirectory ${q(rootDir)} -WindowStyle Hidden`;
    const launched = spawnSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", script], {
      encoding: "utf8",
      windowsHide: true,
    });
    if (launched.error) throw launched.error;
    if (launched.status !== 0) {
      throw new Error((launched.stderr || launched.stdout || "failed to launch the hub").trim());
    }
    return null;
  }

  const child = spawn(process.execPath, [path.join(rootDir, "server.mjs")], {
    cwd: rootDir,
    detached: true,
    stdio: "ignore",
  });
  child.unref();
  return child;
}

function openUrl(url) {
  let child;
  if (process.platform === "win32") {
    child = spawn("cmd", ["/c", "start", "", `"${url}"`], {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
    });
  } else if (process.platform === "darwin") {
    child = spawn("open", [url], { detached: true, stdio: "ignore" });
  } else {
    child = spawn("xdg-open", [url], { detached: true, stdio: "ignore" });
  }
  child.unref();
}

async function cmdStart(args) {
  const port = readConfig().port;
  const already = await isHubUp(port);
  if (!already) {
    const child = startBackgroundHub();
    if (!(await waitForHub(port))) {
      if (child) { try { process.kill(child.pid); } catch {} }
      throw new Error(`hub did not start on port ${port}; run "node server.mjs" to see the error`);
    }
    console.log("hub started in the background");
  } else {
    console.log("hub already running");
  }

  try {
    await api("/api/scan", { method: "POST" });
  } catch (err) {
    console.log(`note: ${err.message}`);
  }

  let hash = "";
  if (args.project) hash = `#/${encodeURIComponent(String(args.project))}`;
  const url = `http://localhost:${port}/${hash}`;
  if (!args["no-open"]) openUrl(url);
  console.log(`open ${url}`);
  console.log("review the project, then copy the next iteration prompt into Claude Code");
  return url;
}

function readPid(file) {
  try {
    const pid = Number(fs.readFileSync(file, "utf8").trim());
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === "EPERM";
  }
}

/** Image name of a live process (lowercase), or "" if unknown. Guards against a PID reused after a reboot. */
function imageName(pid) {
  if (process.platform !== "win32") return "";
  const out = spawnSync("tasklist", ["/FI", `PID eq ${pid}`, "/FO", "CSV", "/NH"], { encoding: "utf8", windowsHide: true });
  const match = /^"([^"]+)"/.exec((out.stdout || "").trim());
  return match ? match[1].toLowerCase() : "";
}

function ours(pid, names) {
  if (!isAlive(pid)) return false;
  const name = imageName(pid);
  return !name || names.includes(name);
}

async function waitGone(pid, timeoutMs) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (!isAlive(pid)) return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  return !isAlive(pid);
}

async function cmdStop() {
  const serverPid = readPid(pidPath);
  const trayPid = readPid(trayPidPath);
  if (!fs.existsSync(pidPath) && !trayPid) {
    console.log("no hub PID recorded — stop a manually started server in its terminal");
    return;
  }

  if (serverPid && ours(serverPid, ["node.exe", "node"])) {
    try {
      process.kill(serverPid);
    } catch (err) {
      if (err.code !== "ESRCH") throw err;
    }
    if (!(await waitGone(serverPid, 5000))) throw new Error(`hub (pid ${serverPid}) did not stop`);
    console.log(`stopped hub (pid ${serverPid})`);
  } else {
    console.log("hub is not running");
  }

  // The tray closes its own icon within a second of the server ending. Kill it only if it hangs.
  if (trayPid && ours(trayPid, ["powershell.exe"])) {
    if (!(await waitGone(trayPid, 3000))) {
      try { process.kill(trayPid); } catch {}
      await waitGone(trayPid, 2000);
      console.log(`stopped tray (pid ${trayPid})`);
    }
  }

  for (const file of [pidPath, trayPidPath]) {
    try { fs.rmSync(file, { force: true }); } catch {}
  }
}

function projectDirById(idOrSlug) {
  const key = String(idOrSlug || "");
  const direct = path.join(projectsDir, key);
  if (fs.existsSync(path.join(direct, "project.json"))) {
    return { dir: direct, slug: key, json: readJson(path.join(direct, "project.json")) };
  }
  let entries = [];
  try {
    entries = fs.readdirSync(projectsDir, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
    const dir = path.join(projectsDir, entry.name);
    const json = readJson(path.join(dir, "project.json"));
    if (json && (json.id === key || entry.name === key)) return { dir, slug: entry.name, json };
  }
  return null;
}

function latestIteration(dir) {
  const iterDir = path.join(dir, "iterations");
  let best = null;
  try {
    for (const name of fs.readdirSync(iterDir)) {
      const m = name.match(/^(\d+)\.json$/);
      if (!m) continue;
      const n = Number(m[1]);
      if (!best || n > best.n) best = { n, file: path.join(iterDir, name) };
    }
  } catch {}
  if (!best) return null;
  return { n: best.n, file: best.file, json: readJson(best.file) };
}

function maxGeneration(dir, groupId) {
  const groupDir = path.join(dir, "groups", groupId);
  let max = 0;
  try {
    for (const entry of fs.readdirSync(groupDir, { withFileTypes: true })) {
      const m = entry.name.match(/^gen-(\d+)$/i);
      if (entry.isDirectory() && m) max = Math.max(max, Number(m[1]));
    }
  } catch {}
  return max;
}

function ensureGroupInProjectFile(project, groupName) {
  const id = slugify(groupName, "group");
  const json = project.json;
  json.groups = Array.isArray(json.groups) ? json.groups : [];
  let existing = json.groups.find((g) => (g.id || slugify(g.name)) === id);
  if (existing) return { id: existing.id || id, name: existing.name || groupName };
  existing = { id, name: String(groupName), order: json.groups.length, createdAt: new Date().toISOString() };
  json.groups.push(existing);
  writeJson(path.join(project.dir, "project.json"), json);
  fs.mkdirSync(path.join(project.dir, "groups", id), { recursive: true });
  return { id, name: existing.name };
}

async function scanAndReport(compact = false) {
  let snap;
  if (await isHubUp()) {
    snap = await api("/api/scan", { method: "POST" });
  } else {
    const store = await localStore();
    store.scan(true);
    snap = store.snapshot();
  }
  if (compact) console.log(`scanned · ${snap.counts.projects} projects · ${snap.counts.groups} groups · ${snap.counts.mockups} mockups`);
  return snap;
}

async function cmdAdd(args) {
  if (!args.project || !args.group || !args.variant || !args.file) {
    throw new Error("--project, --group, --variant and --file are required");
  }
  const project = projectDirById(args.project);
  if (!project) throw new Error(`project not found: ${args.project}`);

  const file = path.resolve(process.cwd(), String(args.file));
  if (!fs.existsSync(file)) throw new Error(`file not found: ${file}`);
  const projectRoot = path.resolve(project.dir);
  if (file !== projectRoot && !file.startsWith(projectRoot + path.sep)) {
    throw new Error(`file must live inside ${projectRoot}`);
  }

  const iteration = latestIteration(project.dir);
  if (!iteration || !iteration.json) throw new Error(`no iteration JSON in ${project.dir}; create the project first`);

  let group = iteration.json.groups?.find(
    (g) => g.id === args.group || slugify(g.id) === slugify(args.group) || slugify(g.name) === slugify(args.group)
  );
  if (!group) {
    if (iteration.json.kind === "project-fresh") {
      const created = ensureGroupInProjectFile(project, String(args.group));
      const generation = maxGeneration(project.dir, created.id) + 1;
      group = {
        id: created.id,
        name: created.name,
        mode: "fresh",
        hasData: true,
        targetGeneration: generation,
        currentGeneration: generation - 1,
      };
      console.log(`added group ${created.id} to ${project.json?.id || project.slug} (project-fresh)`);
    } else {
      throw new Error(
        `group "${args.group}" has no data in iteration ${iteration.n}. Use a group listed with data, or a project-fresh iteration for new groups.`
      );
    }
  }

  const isBaseline = Boolean(args.baseline);
  const mode = isBaseline ? "baseline" : String(args.mode || group.mode || "fresh");
  if (isBaseline) {
    if (!group.baseline?.required) {
      throw new Error(
        `iteration ${iteration.n} does not ask for a baseline for "${group.name || group.id}"; the human requests one in the hub`
      );
    }
    const baseDir = path.resolve(group.baseline.targetDir || path.join(project.dir, "groups", group.id, "gen-000"));
    if (path.dirname(file) !== baseDir) throw new Error(`a baseline must be written to ${baseDir}`);
  } else if (mode === "skip" || mode === "queue" || mode === "baseline" || group.hasData === false) {
    const why = mode === "queue" ? "queued for implementation" : "marked skip";
    throw new Error(`group "${group.name || group.id}" is ${why} in iteration ${iteration.n}; do not generate for it`);
  }

  const generation = isBaseline
    ? 0
    : Number(args.generation ?? group.targetGeneration ?? maxGeneration(project.dir, group.id) + 1);
  if (!Number.isInteger(generation) || generation < 0 || (!isBaseline && generation < 1)) {
    throw new Error("invalid generation");
  }

  const changes =
    args.changes && args.changes !== true
      ? String(args.changes)
          .split("|")
          .map((c) => c.trim())
          .filter(Boolean)
      : [];
  const sourceIds = Array.isArray(group.ratings)
    ? group.ratings.map((r) => r.id)
    : Array.isArray(group.sources)
      ? group.sources.map((r) => r.id)
      : Array.isArray(group.keeps)
        ? [...new Set(group.keeps.map((k) => k.mockupId))]
        : [];

  const variant = String(args.variant);
  const sidecar = file.replace(/\.html?$/i, "") + ".json";
  const existing = readJson(sidecar) || {};
  const meta = {
    schema: "mockup-hub/mockup@1",
    project: project.json.id || project.slug,
    group: group.id,
    iteration: Number(args.iteration ?? iteration.n),
    generation,
    variant,
    mode,
    parentMockupId: isBaseline ? null : args.parent ? String(args.parent) : group.base?.id || null,
    sourceMockupIds: isBaseline ? [] : sourceIds,
    title: String(
      args.title || (isBaseline ? `${group.name || group.id} · current app` : `${group.name || group.id} · iteration ${iteration.n} ${variant}`)
    ),
    agent: String(args.agent || "agent"),
    notes: String(args.notes || (isBaseline ? "Replica of the current app (baseline)." : "")),
    changes,
    ...(isBaseline ? { baseline: true } : {}),
    createdAt: existing.createdAt || new Date().toISOString(),
  };
  writeJson(sidecar, meta);
  console.log(`sidecar written: ${relFromRoot(sidecar)} (generation ${generation}, mode ${mode})`);
  if (!isBaseline && Number.isInteger(group.variantCount)) {
    let have = 0;
    try {
      have = fs.readdirSync(path.dirname(file)).filter((n) => n.endsWith(".json")).length;
    } catch {}
    console.log(`  ${group.name || group.id}: ${have} of ${group.variantCount} requested variant(s) registered in this generation`);
  }
  if (!isBaseline && !changes.length && ["evolve", "revise", "combine", "sources", "ratings"].includes(mode)) {
    console.log('  tip: list what changed with --changes "first change|second change"');
  }

  try {
    const snap = await scanAndReport(true);
    console.log(`${snap.counts.mockups} mockups indexed`);
  } catch (e) {
    console.log(`note: ${e.message}`);
    console.log("the file is ready; run `node cli.mjs scan` once the hub is running");
  }
}

async function cmdProjectCreate(args) {
  const name = args.name && args.name !== true ? String(args.name) : "";
  if (!name) throw new Error("--name is required");
  const groups = args.groups && args.groups !== true ? String(args.groups) : "";
  let initialPrompt = args.prompt && args.prompt !== true ? String(args.prompt) : "";
  if (args["prompt-file"] && args["prompt-file"] !== true) {
    initialPrompt = fs.readFileSync(path.resolve(process.cwd(), String(args["prompt-file"])), "utf8");
  }
  const payload = {
    name,
    id: args.id ? String(args.id) : undefined,
    groups,
    initialPrompt,
    appPath: args["app-path"] && args["app-path"] !== true ? String(args["app-path"]) : undefined,
    variantCount: args.variants && args.variants !== true ? Number(args.variants) : undefined,
  };

  let snap;
  let before = new Set();
  if (await isHubUp()) {
    before = new Set((await api("/api/state")).projects.map((p) => p.id));
    snap = await api("/api/projects", { method: "POST", body: JSON.stringify(payload) });
  } else {
    const store = await localStore();
    before = new Set(store.snapshot().projects.map((p) => p.id));
    snap = store.createProject(payload);
  }
  const project =
    snap.projects.find((p) => !before.has(p.id)) ||
    snap.projects.find((p) => p.name === name) ||
    snap.projects[snap.projects.length - 1];
  console.log(`\ncreated project ${project.id}`);
  console.log(`  root: ${project.rootAbs}`);
  console.log(`  md:   ${project.rootAbs}${path.sep}${path.basename(project.mdFile)}`);
  console.log(`  iteration: ${project.prompt?.file || "iterations/000.json"}`);
  console.log("\n" + (project.prompt?.prompt || ""));
  return project;
}

function printProject(project) {
  console.log(`\n${project.name}  (${project.id})  [${project.status || "active"}]`);
  console.log(`  root: ${project.rootAbs}`);
  if (project.app?.path) console.log(`  app: ${project.app.path}`);
  console.log(`  initial prompt: ${project.initialPrompt || "—"}`);
  console.log(`  groups: ${project.groups.length}  ·  implementation queue: ${project.implementation?.length || 0}`);
  for (const g of project.groups) {
    const winner = g.latestWinnerId ? `winner ${g.generations.at(-1)?.mockups.find((m) => m.id === g.latestWinnerId)?.variant || "?"}` : "no winner";
    const queued = g.queuedForImplementation ? `  QUEUED ${g.implementationMockupId}` : "";
    const extra = [
      g.baseline ? "baseline" : "",
      g.fidelity && g.fidelity !== "free" ? `fidelity ${g.fidelity}` : "",
      g.keepCount ? `${g.keepCount} keeps` : "",
    ]
      .filter(Boolean)
      .join(", ");
    console.log(
      `    ${g.name.padEnd(20)} gens ${g.generationCount}  mockups ${g.mockupCount}  ${winner}${queued}${g.hibernated && !g.queuedForImplementation ? "  (hibernated)" : ""}${extra ? `  (${extra})` : ""}`
    );
  }
  if (project.rules?.length) {
    console.log(`  rules:`);
    for (const r of project.rules) console.log(`    - ${r.text}${r.groupId ? `  [${r.groupId}]` : ""}`);
  }
  if (project.warnings?.length) {
    console.log(`  warnings:`);
    for (const w of project.warnings) console.log(`    ! ${w.message}`);
  }
  if (project.prompt) {
    console.log(`  latest iteration: ${project.prompt.iteration} (${project.prompt.kind}) ${project.prompt.file}`);
    console.log(
      `  with data: ${project.prompt.summary.withData.map((g) => g.id).join(", ") || "—"}  ·  without: ${project.prompt.summary.withoutData.map((g) => g.id).join(", ") || "—"}  ·  queued: ${(project.prompt.summary.queued || []).map((g) => g.id).join(", ") || "—"}`
    );
  }
}

const HELP = `
Mockup Hub CLI  (project / group / generation model)

  node cli.mjs start [--project <id>] [--no-open]
                                        start/reconnect the hub and open the site
  node cli.mjs stop                     stop the background hub
  node cli.mjs serve                    run the hub in the foreground
  node cli.mjs scan                     rescan project folders
  node cli.mjs list                     list projects, groups, generations
  node cli.mjs open                     print the hub URL
  node cli.mjs migrate [--from-legacy]  run/refresh the legacy import

  node cli.mjs project create --name "<name>" [--id <slug>] [--groups "A,B,C"]
                                        [--prompt "<text>" | --prompt-file <path>]
                                        [--app-path <app source folder>] [--variants <n>]
  node cli.mjs project list [--all]     (archived projects are hidden without --all)
  node cli.mjs project show --project <id>
  node cli.mjs project status --project <id> --set active|done|archived
  node cli.mjs project group add --project <id> --name "<group>" [--sources "mk_a,mk_b"]

  node cli.mjs add --project <id> --group <group> --iteration <n> --variant <A>
                   --file <path/to/A.html> [--notes "..."] [--agent "..."]
                   [--changes "change one|change two"]
                   [--mode evolve|ratings|fresh|revise|combine|sources] [--parent <mockupId>]
  node cli.mjs add ... --baseline --variant current --file <group>/gen-000/current.html
                                        register the current-app replica (only when the
                                        iteration asks for a baseline)

  node cli.mjs prompt --project <id> [--json]

Notes:
  - Projects live under projects/<slug>/ and are owned by the hub.
  - Every mockup HTML needs a sidecar JSON next to it; "add" writes it for you.
  - "add" reads the latest iteration JSON for generation, mode, base, and ratings.
  - See AGENTS.md and ~/.claude/skills/mockup-hub/SKILL.md for the full contract.
`;

async function main() {
  const argv = process.argv.slice(2);
  const cmd = argv[0];
  const sub = cmd === "project" ? argv[1] : null;
  const args = parseArgs(cmd === "project" ? argv.slice(2) : argv.slice(1));

  if (!cmd || cmd === "help" || cmd === "--help" || cmd === "-h") {
    console.log(HELP);
    return;
  }

  if (cmd === "start") {
    await cmdStart(args);
    return;
  }

  if (cmd === "stop") {
    await cmdStop();
    return;
  }

  if (cmd === "serve") {
    await import("./server.mjs");
    return;
  }

  if (cmd === "open") {
    console.log(baseUrl());
    return;
  }

  if (cmd === "scan") {
    await scanAndReport(true);
    return;
  }

  if (cmd === "list") {
    let snap;
    if (await isHubUp()) snap = await api("/api/state");
    else snap = (await localStore()).snapshot();
    console.log(`\n${snap.title}  ·  ${baseUrl()}\n`);
    if (!snap.projects.length) {
      console.log("(no projects yet — create one with: node cli.mjs project create --name \"My Project\" --groups \"A,B\")");
      return;
    }
    for (const project of snap.projects) printProject(project);
    console.log("");
    return;
  }

  if (cmd === "brief") {
    throw new Error('"brief" was removed — use: node cli.mjs prompt --project <id>');
  }

  if (cmd === "add") {
    await cmdAdd(args);
    return;
  }

  if (cmd === "prompt") {
    if (!args.project) throw new Error("--project is required");
    let data;
    if (await isHubUp()) {
      data = await api(`/api/projects/${encodeURIComponent(String(args.project))}/iteration-prompt`);
    } else {
      const store = await localStore();
      data = store.iterationPrompt(String(args.project));
      if (!data) throw new Error(`no iteration prompt for ${args.project}`);
    }
    if (args.json) console.log(JSON.stringify(data, null, 2));
    else console.log("\n" + data.prompt + "\n");
    return;
  }

  if (cmd === "migrate") {
    let result;
    if (await isHubUp()) {
      result = (
        await api("/api/migrate", {
          method: "POST",
          body: JSON.stringify({ force: Boolean(args["from-legacy"]) }),
        })
      ).migrate;
    } else {
      const store = await localStore();
      result = store.migrate(Boolean(args["from-legacy"]));
    }
    console.log(`migration: ${JSON.stringify(result)}`);
    return;
  }

  if (cmd === "project" && sub === "create") {
    await cmdProjectCreate(args);
    return;
  }

  if (cmd === "project" && sub === "list") {
    let snap;
    if (await isHubUp()) snap = await api("/api/state");
    else snap = (await localStore()).snapshot();
    if (!snap.projects.length) console.log("(no projects)");
    for (const p of snap.projects) {
      if (p.status === "archived" && !args.all) continue;
      console.log(`${p.id.padEnd(36)} ${p.name.padEnd(32)} ${String(p.status || "active").padEnd(9)} ${p.groups.length} groups  ${p.root}`);
    }
    return;
  }

  if (cmd === "project" && sub === "status") {
    if (!args.project || !args.set || args.set === true) throw new Error("--project and --set active|done|archived are required");
    let snap;
    if (await isHubUp()) {
      snap = await api(`/api/projects/${encodeURIComponent(String(args.project))}`, {
        method: "PATCH",
        body: JSON.stringify({ status: String(args.set) }),
      });
    } else {
      snap = (await localStore()).setProjectStatus(String(args.project), String(args.set));
    }
    const project = snap.projects.find((p) => p.id === args.project || p.slug === args.project);
    console.log(`${project?.id || args.project} → ${project?.status || args.set}`);
    return;
  }

  if (cmd === "project" && sub === "show") {
    if (!args.project) throw new Error("--project is required");
    let project;
    if (await isHubUp()) {
      const snap = await api("/api/state");
      project = snap.projects.find((p) => p.id === args.project || p.slug === args.project);
    } else {
      project = (await localStore()).projectView(String(args.project));
    }
    if (!project) throw new Error(`project not found: ${args.project}`);
    printProject(project);
    return;
  }

  if (cmd === "project" && sub === "group" && argv[2] === "add") {
    // project group add --project ... --name ...
    const groupArgs = parseArgs(argv.slice(3));
    if (!groupArgs.project || !groupArgs.name) throw new Error("--project and --name are required");
    const sourceMockupIds =
      groupArgs.sources && groupArgs.sources !== true
        ? String(groupArgs.sources).split(",").map((x) => x.trim()).filter(Boolean)
        : [];
    let snap;
    if (await isHubUp()) {
      snap = await api(`/api/projects/${encodeURIComponent(String(groupArgs.project))}/groups`, {
        method: "POST",
        body: JSON.stringify({ name: String(groupArgs.name), sourceMockupIds }),
      });
    } else {
      const store = await localStore();
      snap = store.addGroup(String(groupArgs.project), String(groupArgs.name), { sourceMockupIds });
    }
    const project = snap.projects.find((p) => p.id === groupArgs.project || p.slug === groupArgs.project) || snap.projects.at(-1);
    console.log(`group added · ${project?.groups.map((g) => g.id).join(", ")}`);
    return;
  }

  console.log(HELP);
  process.exitCode = 1;
}

main().catch((err) => {
  console.error("error: " + err.message);
  process.exitCode = 1;
});
