import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";

const nowIso = () => new Date().toISOString();
const sha = (s) => crypto.createHash("sha1").update(s).digest("hex").slice(0, 10);
const pad3 = (n) => String(n).padStart(3, "0");

// Modes a generation can carry. "baseline" is the gen-000 current-app replica;
// "revise" is a one-variant quick fix; "combine" builds from keep-tags;
// "sources" builds from an explicit list of mockups (fork / merge).
const MODES = new Set(["initial", "evolve", "ratings", "fresh", "revise", "combine", "sources", "baseline"]);
// Modes the human can choose in an iteration plan.
const PLAN_MODES = new Set(["evolve", "ratings", "fresh", "revise", "combine", "sources"]);
const ITERATION_KINDS = new Set(["initial", "iterate", "project-fresh"]);

export const VERDICTS = ["reject", "maybe", "strong"];
const VERDICT_SET = new Set(VERDICTS);
export const PROJECT_STATUSES = ["active", "done", "archived"];
export const FIDELITY = {
  "keep-layout": "Keep the baseline's structure and element positions. Restyle only (color, type, spacing, decoration).",
  "keep-function": "Every control, section and behaviour of the baseline must still exist and work. Layout and style may change.",
  free: "No constraint from the current app.",
};
export const CHANGE_BUDGETS = {
  "1-element": "Change exactly 1 notable element per variant; keep everything else identical to the base.",
  "1-2": "Change 1–2 elements per variant.",
  "3-5": "Change 3–5 elements per variant.",
  restyle: "Layout is locked; change only visual style (color, type, texture, decoration).",
  free: "Any amount of change.",
};
const DEFAULT_VARIANTS = 4;
// Bumped when the page needs something an older running server does not have.
export const API_VERSION = 4;
const VARIETY = "How each variant gets there is up to you. Make them clearly different from each other.";

export function starsToVerdict(stars) {
  const n = Number(stars);
  if (!Number.isInteger(n) || n < 1) return null;
  if (n <= 2) return "reject";
  if (n === 3) return "maybe";
  return "strong";
}

function cleanVerdict(value) {
  if (value === null || value === undefined || value === "") return null;
  const v = String(value).toLowerCase();
  if (!VERDICT_SET.has(v)) throw new Error(`verdict must be one of ${VERDICTS.join(", ")}`);
  return v;
}

function cleanVariantCount(value, fallback = DEFAULT_VARIANTS) {
  if (value === null || value === undefined || value === "") return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > 20) throw new Error("variant count must be 1–20");
  return n;
}

function cleanChangeBudget(value) {
  const v = String(value || "free");
  return CHANGE_BUDGETS[v] ? v : "free";
}

function cleanFidelity(value) {
  const v = String(value || "free");
  return FIDELITY[v] ? v : "free";
}

function cleanPin(pin) {
  if (!pin || typeof pin !== "object") return null;
  const n = (v) => (Number.isFinite(Number(v)) ? Math.round(Number(v)) : null);
  const x = n(pin.x);
  const y = n(pin.y);
  if (x === null || y === null) return null;
  const out = { x, y };
  const w = n(pin.w);
  const h = n(pin.h);
  if (w && h && w > 0 && h > 0) {
    out.w = w;
    out.h = h;
  }
  if (pin.selector) out.selector = String(pin.selector).slice(0, 300);
  if (pin.snippet) out.snippet = String(pin.snippet).replace(/\s+/g, " ").trim().slice(0, 120);
  out.viewport = pin.viewport === "mobile" ? "mobile" : "desktop";
  return out;
}

// Optional one-line idea per variant, in order. Blank means "the agent decides".
// Null when the human gave none, so the agent is not steered by accident.
function cleanIdeas(ideas, count) {
  if (!Array.isArray(ideas)) return null;
  const out = Array.from({ length: count }, (_, i) => {
    const idea = String(ideas[i] ?? "").replace(/\s+/g, " ").trim();
    if (idea.length > 300) throw new Error("an idea is too long");
    return { variant: String.fromCharCode(65 + i), idea: idea || null };
  });
  return out.some((x) => x.idea) ? out : null;
}

const newId = (prefix) => prefix + "_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 6);

export function slugify(value, fallback = "project") {
  const out = String(value ?? "")
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return out || fallback;
}

export function sanitizeFilename(value, fallback = "project") {
  const out = String(value ?? "")
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, "-")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^\.+$/, "")
    .replace(/[. ]+$/, "")
    .slice(0, 120);
  return out || fallback;
}

function writeFileAtomic(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + ".tmp-" + process.pid + "-" + Math.random().toString(36).slice(2, 8);
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, file);
}

function writeJsonAtomic(file, data) {
  writeFileAtomic(file, JSON.stringify(data, null, 2) + "\n");
}

function readJsonFile(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function isFile(p) {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

function isDir(p) {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function num(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function isLegacyState(raw) {
  if (!raw || typeof raw !== "object") return false;
  if (raw.version === 1) return true;
  if (raw.version !== 2 && raw.pages && !raw.projects) return true;
  return false;
}

function isV2State(raw) {
  return Boolean(raw && typeof raw === "object" && raw.version === 2 && raw.projects && typeof raw.projects === "object");
}

function sidecarFor(file) {
  return file.replace(/\.html?$/i, "") + ".json";
}

function htmlFiles(dir, out = []) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) htmlFiles(p, out);
    else if (/\.html?$/i.test(entry.name)) out.push(p);
  }
  return out;
}

function copyIfExists(src, dest) {
  if (!isFile(src)) return false;
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(src, dest);
  return true;
}

function copyAssetTree(srcDir, destDir, { skipHtml = true } = {}) {
  let entries;
  try {
    entries = fs.readdirSync(srcDir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
    if (!skipHtml && /\.html?$/i.test(entry.name)) continue;
    const src = path.join(srcDir, entry.name);
    const dest = path.join(destDir, entry.name);
    if (entry.isDirectory()) {
      copyAssetTree(src, dest, { skipHtml });
      continue;
    }
    if (skipHtml && /\.html?$/i.test(entry.name)) continue;
    if (/\.json$/i.test(entry.name)) continue;
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    try {
      fs.copyFileSync(src, dest);
    } catch {}
  }
}

function freshState() {
  return {
    version: 2,
    createdAt: nowIso(),
    projects: {},
    groups: {},
    generations: {},
    mockups: {},
    reviews: {},
    iterations: {},
    closedTabs: {},
    migratedFromLegacy: false,
  };
}

function normalizeState(raw) {
  const state = isV2State(raw) ? raw : freshState();
  state.version = 2;
  state.projects ||= {};
  state.groups ||= {};
  state.generations ||= {};
  state.mockups ||= {};
  state.reviews ||= {};
  state.iterations ||= {};
  state.closedTabs ||= {};
  if (!Array.isArray(raw?.reviews)) {
    for (const [id, review] of Object.entries(state.reviews)) {
      if (!review || typeof review !== "object") {
        delete state.reviews[id];
        continue;
      }
      normalizeReview(review);
    }
  } else {
    state.reviews = {};
  }
  return state;
}

// v3: stars → verdict (one-time, keeps the original as legacyStars).
function normalizeReview(review) {
  review.messages = Array.isArray(review.messages) ? review.messages : [];
  review.keeps = Array.isArray(review.keeps) ? review.keeps : [];
  if ("stars" in review) {
    if (Number.isInteger(review.stars)) {
      review.legacyStars = review.stars;
      if (!("verdict" in review)) review.verdict = starsToVerdict(review.stars);
    }
    delete review.stars;
  }
  if (!VERDICT_SET.has(review.verdict)) review.verdict = null;
  return review;
}

function freshReview() {
  return { verdict: null, messages: [], keeps: [], updatedAt: nowIso() };
}

function verdictString(verdict) {
  return verdict || "unreviewed";
}

function mockupId(projectId, groupId, generation, variant) {
  return "mk_" + sha(`${projectId}/${groupId}|${generation}|${variant}`);
}

function groupKey(projectId, groupId) {
  return `${projectId}/${groupId}`;
}

function generationKey(projectId, groupId, index) {
  return `${projectId}/${groupId}#${index}`;
}

function normalizeGroupList(rawGroups) {
  const out = [];
  const seen = new Set();
  for (const item of Array.isArray(rawGroups) ? rawGroups : []) {
    if (!item) continue;
    const name = String(typeof item === "string" ? item : item.name || item.id || "").trim();
    if (!name) continue;
    let id = slugify(typeof item === "object" && item.id ? item.id : name, "group");
    let n = 2;
    while (seen.has(id)) id = `${slugify(name, "group")}-${n++}`;
    seen.add(id);
    const entry = { id, name, order: out.length, createdAt: (typeof item === "object" && item.createdAt) || nowIso() };
    if (typeof item === "object" && item.fidelity) entry.fidelity = cleanFidelity(item.fidelity);
    out.push(entry);
  }
  return out;
}

function prettifyId(id) {
  return String(id)
    .split(/[-_]+/)
    .filter(Boolean)
    .map((s) => s.charAt(0).toUpperCase() + s.slice(1))
    .join(" ");
}

export function createStore(rootDir) {
  const configPath = path.join(rootDir, "hub.config.json");
  const legacyConfigPath = path.join(rootDir, "hub.config.legacy.json");
  const dataDir = path.join(rootDir, "data");
  const statePath = path.join(dataDir, "state.json");
  const legacyStatePath = path.join(dataDir, "state.legacy.json");
  const eventsPath = path.join(dataDir, "events.jsonl");
  const projectsDir = path.join(rootDir, "projects");
  const migratingPath = path.join(dataDir, ".migrating");

  let config = { title: "Mockup Hub", port: 4320 };
  let state = freshState();
  let lastScan = 0;
  let migrationReport = null;

  /* ------------------------------------------------------------------ config */

  function readConfigRaw() {
    const raw = readJsonFile(configPath);
    return raw && typeof raw === "object" ? raw : {};
  }

  function loadConfig() {
    const raw = readConfigRaw();
    config = {
      title: raw.title || "Mockup Hub",
      port: Number(raw.port) || 4320,
    };
    return raw;
  }

  function getConfig() {
    return config;
  }

  function getPort() {
    return config.port;
  }

  function reduceConfigFile() {
    writeJsonAtomic(configPath, { title: config.title, port: config.port });
  }

  /* ------------------------------------------------------------------- state */

  function saveState() {
    state.version = 2;
    writeJsonAtomic(statePath, state);
  }

  function recordEvent(type, data = {}) {
    try {
      fs.mkdirSync(dataDir, { recursive: true });
      fs.appendFileSync(eventsPath, JSON.stringify({ at: nowIso(), type, ...data }) + "\n");
    } catch {}
  }

  /* ---------------------------------------------------------------- projects */

  function projectRoot(project) {
    return path.join(rootDir, String(project.root || `projects/${project.slug || project.id}`));
  }

  function projectJsonPath(project) {
    return path.join(projectRoot(project), "project.json");
  }

  function projectMdPath(project) {
    return path.join(projectRoot(project), sanitizeFilename(project.name, project.id) + ".md");
  }

  function projectMdRel(project) {
    return path
      .relative(rootDir, projectMdPath(project))
      .split(path.sep)
      .join("/");
  }

  function iterationDir(project) {
    return path.join(projectRoot(project), "iterations");
  }

  function cliPath() {
    return path.join(rootDir, "cli.mjs");
  }

  function agentsPath() {
    return path.join(rootDir, "AGENTS.md");
  }

  function skillPath() {
    return path.join(os.homedir(), ".claude", "skills", "mockup-hub", "SKILL.md");
  }

  function listProjectDirs() {
    const out = [];
    let entries;
    try {
      entries = fs.readdirSync(projectsDir, { withFileTypes: true });
    } catch {
      return out;
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
      const root = path.join(projectsDir, entry.name);
      const projectJson = readJsonFile(path.join(root, "project.json"));
      if (!projectJson) continue;
      out.push({ slug: entry.name, root, projectJson });
    }
    return out;
  }

  function findProjectAny(idOrSlug) {
    const key = String(idOrSlug || "");
    if (state.projects[key]) return state.projects[key];
    return Object.values(state.projects).find((p) => p.slug === key || p.id === key) || null;
  }

  function projectGroups(project) {
    return (project.groups || [])
      .map((id) => state.groups[groupKey(project.id, id)])
      .filter(Boolean)
      .sort((a, b) => a.order - b.order || a.name.localeCompare(b.name));
  }

  function ensureGroup(projectId, group) {
    const key = groupKey(projectId, group.id);
    let g = state.groups[key];
    if (!g) {
      g = state.groups[key] = {
        key,
        projectId,
        id: group.id,
        name: group.name || group.id,
        order: num(group.order) ?? 0,
        nextGeneration: 1,
        latestGeneration: 0,
        baseMockupId: null,
        ratingContextIds: [],
        hibernated: false,
        seenGeneration: 0,
        implementationMockupId: null,
        queuedAt: null,
        fidelity: cleanFidelity(group.fidelity),
        seedSourceIds: [],
        createdAt: group.createdAt || nowIso(),
      };
    } else {
      if (group.name) g.name = String(group.name);
      if (group.order != null) g.order = num(group.order) ?? g.order;
      g.fidelity = cleanFidelity(group.fidelity ?? g.fidelity);
      if (!Array.isArray(g.seedSourceIds)) g.seedSourceIds = [];
    }
    return g;
  }

  function removeGroup(projectId, groupId) {
    const key = groupKey(projectId, groupId);
    const mockupIds = Object.values(state.mockups)
      .filter((m) => m.projectId === projectId && m.groupId === groupId)
      .map((m) => m.id);
    for (const id of mockupIds) {
      delete state.mockups[id];
      delete state.reviews[id];
    }
    for (const [gkey, gen] of Object.entries(state.generations)) {
      if (gen.projectId === projectId && gen.groupId === groupId) delete state.generations[gkey];
    }
    delete state.groups[key];
    if (state.closedTabs[projectId]) {
      state.closedTabs[projectId] = state.closedTabs[projectId].filter((id) => id !== groupId);
    }
  }

  /* --------------------------------------------------------------- iteration */

  function assetsDir(project) {
    return path.join(projectRoot(project), "assets");
  }

  function rulesFor(project, groupId = null) {
    return (project.rules || [])
      .filter((r) => !r.groupId || (groupId && r.groupId === groupId))
      .map((r) => r.text);
  }

  // Optional per-group fields copied from a plan entry into the iteration JSON.
  const ENTRY_FIELDS = [
    "variantCount",
    "changeBudget",
    "fidelity",
    "rules",
    "assetsRelative",
    "baseline",
    "base",
    "suggestedVariant",
    "ratings",
    "keeps",
    "sources",
    "references",
    "ideas",
    "variety",
  ];

  function buildIterationJson({ project, kind, iteration, entries, projectNote = "" }) {
    const rootAbs = projectRoot(project);
    const json = {
      schema: "mockup-hub/iteration@2",
      iteration,
      kind,
      project: {
        id: project.id,
        name: project.name,
        root: rootAbs,
        initialPrompt: project.initialPrompt || "",
        app: project.app?.path ? { path: project.app.path } : null,
      },
      files: {
        project: projectJsonPath(project),
        md: projectMdPath(project),
        iteration: path.join(iterationDir(project), pad3(iteration) + ".json"),
        agents: agentsPath(),
        skill: skillPath(),
        assets: assetsDir(project),
      },
      rules: rulesFor(project),
      summary: {
        withData: [],
        withoutData: [],
        queued: [],
      },
      projectNote: kind === "project-fresh" ? String(projectNote || "") : "",
      groups: [],
      registration: {},
    };

    const withData = [];
    const withoutData = [];
    const queued = [];

    json.groups = entries.map((entry, i) => {
      const index = i + 1;
      const g = {
        index,
        id: entry.id,
        name: entry.name,
        mode: entry.mode,
        hasData: Boolean(entry.hasData),
        targetGeneration: entry.targetGeneration,
        currentGeneration: entry.currentGeneration,
        targetDir: entry.targetDir,
      };
      for (const field of ENTRY_FIELDS) {
        const value = entry[field];
        if (value === undefined || value === null) continue;
        if (Array.isArray(value) && !value.length && field !== "rules") continue;
        g[field] = value;
      }
      if (entry.notes && entry.notes.length) g.notes = entry.notes;
      if (entry.currentMockups) g.currentMockups = entry.currentMockups;
      if (entry.mode === "queue") {
        if (entry.queued) g.queued = entry.queued;
        queued.push({
          index,
          id: entry.id,
          name: entry.name,
          mockupId: entry.queued?.id || null,
          variant: entry.queued?.variant || null,
        });
      } else if (entry.hasData) {
        withData.push({ index, id: entry.id, name: entry.name, mode: entry.mode });
      } else {
        withoutData.push({ index, id: entry.id, name: entry.name });
      }
      return g;
    });

    json.summary.withData = withData;
    json.summary.withoutData = withoutData;
    json.summary.queued = queued;

    const regGroup = json.groups.find((g) => g.hasData) || json.groups[0] || null;
    const firstTarget = regGroup?.targetDir || rootAbs;
    const sidecar = {
      project: project.id,
      group: "<group>",
      iteration,
      generation: regGroup?.targetGeneration || 1,
      variant: "<VARIANT>",
      mode: regGroup?.mode || "fresh",
      parentMockupId: regGroup?.base?.id || null,
      sourceMockupIds: sourceIdsOf(regGroup),
      notes: "<why this variant exists>",
      changes: ["<what changed vs the base/sources>"],
    };
    const command =
      `node "${cliPath()}" add --project ${project.id} --group <group> --iteration ${iteration} ` +
      `--variant <VARIANT> --file "${path.join(firstTarget, "<VARIANT>.html")}" ` +
      `--notes "<why>" --changes "<change 1>|<change 2>" --agent "claude-code/<model>"`;
    const baselineCommand =
      `node "${cliPath()}" add --project ${project.id} --group <group> --iteration ${iteration} --baseline ` +
      `--variant current --file "${path.join(rootAbs, "groups", "<group>", "gen-000", "current.html")}" --agent "claude-code/<model>"`;
    json.registration = { command, sidecar };
    if (json.groups.some((g) => g.baseline?.required)) json.registration.baselineCommand = baselineCommand;
    return json;
  }

  function sourceIdsOf(group) {
    if (!group) return [];
    if (Array.isArray(group.ratings)) return group.ratings.map((r) => r.id);
    if (Array.isArray(group.sources)) return group.sources.map((r) => r.id);
    if (Array.isArray(group.keeps)) return [...new Set(group.keeps.map((k) => k.mockupId))];
    return [];
  }

  const BUDGET_SHORT = {
    "1-element": "1 element each",
    "1-2": "1–2 changes each",
    "3-5": "3–5 changes each",
    restyle: "restyle only",
    free: "",
  };

  function describeGroupLine(g) {
    const bits = [`${g.index}. ${g.name}`, `mode ${g.mode}`];
    if (g.variantCount) bits.push(`${g.variantCount} variant${g.variantCount === 1 ? "" : "s"}`);
    const budgetId = g.changeBudget?.id || g.changeBudget;
    if (budgetId && BUDGET_SHORT[budgetId]) bits.push(BUDGET_SHORT[budgetId]);
    const fid = g.fidelity?.id || g.fidelity;
    if (fid && fid !== "free") bits.push(`fidelity ${fid}`);
    if (g.suggestedVariant) bits.push(`variant ${g.suggestedVariant}`);
    return bits.join(" — ");
  }

  function pushGroupLines(lines, g) {
    lines.push(describeGroupLine(g));
    if (g.ideas) {
      lines.push("   Ideas for each variant:");
      for (const x of g.ideas) lines.push(`   ${x.variant}: ${x.idea || "your choice"}`);
    } else if (g.variety) {
      lines.push(`   ${g.variety}`);
    }
  }

  function pushRules(lines, json) {
    const all = new Set(json.rules || []);
    for (const g of json.groups || []) for (const r of g.rules || []) all.add(r);
    if (!all.size) return;
    lines.push("Rules (must follow; per-group rules are in the JSON):");
    for (const r of all) lines.push(`- ${r}`);
    lines.push("");
  }

  function pushBaselines(lines, json) {
    const need = (json.groups || []).filter((g) => g.baseline?.required);
    if (!need.length) return;
    lines.push(
      `Baseline first: for each group below, read the app source at ${json.project.app?.path || "(the app)"} and write a faithful replica of the CURRENT UI (no redesign) to the named file, then register it with registration.baselineCommand:`
    );
    for (const g of need) lines.push(`- ${g.name} — ${g.baseline.file}`);
    lines.push("");
  }

  function buildPrompt(json) {
    const p = json.project;
    const lines = [];
    const label =
      json.kind === "implementation"
        ? `MOCKUP IMPLEMENTATION — ${p.name}`
        : json.kind === "project-fresh"
          ? `MOCKUP PROJECT FRESH — ${p.name}`
          : json.kind === "initial"
            ? `MOCKUP PROJECT — ${p.name}`
            : `MOCKUP ITERATION ${json.iteration} — ${p.name}`;
    lines.push(label);
    lines.push(`Kind: ${json.kind}`);
    lines.push("");
    lines.push("Read this JSON first:");
    lines.push(json.files.iteration);
    lines.push("");
    lines.push("Contract:");
    lines.push(json.files.agents);
    lines.push(json.files.skill);
    lines.push("");

    if (json.kind === "implementation") {
      lines.push(
        "All selected groups are queued for implementation. Use the queued mockup files as the final visual spec. Do not generate new mockups and do not modify the mockup files."
      );
      lines.push("");
      pushRules(lines, json);
      lines.push("Queued for implementation:");
      const queue = Array.isArray(json.implementation) ? json.implementation : [];
      if (queue.length) {
        for (const q of queue) lines.push(`${q.groupName} — ${q.variant} (${verdictString(q.verdict)}) — ${q.file}`);
      } else {
        lines.push("- none");
      }
      lines.push("");
      lines.push("Then run:");
      lines.push(`node "${cliPath()}" scan`);
      return lines.join("\n");
    }

    pushRules(lines, json);
    pushBaselines(lines, json);

    if (json.kind === "project-fresh") {
      lines.push(
        "This is a project-level fresh iteration. Before generating, suggest group ideas from projectNote (current groups plus any new ones) and let the human pick which to generate with a multi-select question. Then generate a fresh generation for each selected group, using projectNote as the direction. Unselected groups are skipped. Do not delete or hibernate groups."
      );
      lines.push("");
      if (json.projectNote) {
        lines.push("Project note:");
        lines.push(json.projectNote);
        lines.push("");
      }
      lines.push("Current groups (offer these, plus new ideas, for the human to select):");
      for (const g of json.groups) {
        lines.push(`${describeGroupLine(g)} — write to ${g.targetDir}`);
      }
    } else {
      const withData = json.groups.filter((g) => g.hasData);
      const queued = json.groups.filter((g) => g.mode === "queue");
      const withoutData = json.groups.filter((g) => !g.hasData && g.mode !== "queue");
      if (json.kind === "initial") {
        lines.push("Generate a new generation for every group below, following each group's mode and variant count.");
        lines.push("");
        lines.push("Groups to mock up:");
        for (const g of withData) lines.push(`${describeGroupLine(g)} — write to ${g.targetDir}`);
      } else {
        lines.push("Groups with iteration data (iterate these):");
        if (withData.length) {
          for (const g of withData) pushGroupLines(lines, g);
        } else {
          lines.push("- none");
        }
        lines.push("");
        lines.push("Groups queued for implementation (do NOT generate mockups):");
        if (queued.length) {
          for (const g of queued) {
            const v = g.queued?.variant ? ` — queued ${g.queued.variant}` : "";
            lines.push(`${g.index}. ${g.name}${v}`);
          }
        } else {
          lines.push("- none");
        }
        lines.push("");
        lines.push("Groups with no comments or reviews (do NOT iterate):");
        if (withoutData.length) {
          for (const g of withoutData) lines.push(`${g.index}. ${g.name}`);
        } else {
          lines.push("- none");
        }
        lines.push("");
        lines.push(
          "All group notes, verdicts, pinned feedback, keeps, base/source files, rules, target folders, and the exact registration command are in the JSON."
        );
        lines.push(
          "Follow the mode, variantCount, changeBudget and fidelity for each group with data. Do not generate for groups queued for implementation or listed with no data. Do not change human verdicts, notes, keeps, rules, or queued selections."
        );
      }
    }

    lines.push("");
    lines.push(`Shared assets (data, logos, fixtures) go in: ${json.files.assets}`);
    lines.push("");
    lines.push(`Registration command (replace <group>, <VARIANT>, and paths; list your changes with --changes):`);
    lines.push(json.registration.command);
    lines.push("");
    lines.push("Then run:");
    lines.push(`node "${cliPath()}" scan`);
    return lines.join("\n");
  }

  function nextIterationNumber(project) {
    const dir = iterationDir(project);
    let max = -1;
    try {
      for (const name of fs.readdirSync(dir)) {
        const m = name.match(/^(\d+)\.json$/);
        if (m) max = Math.max(max, Number(m[1]));
      }
    } catch {}
    return Math.max(max, state.iterations[project.id]?.latest ?? -1) + 1;
  }

  function latestIterationFile(project) {
    const dir = iterationDir(project);
    let max = -1;
    let file = null;
    try {
      for (const name of fs.readdirSync(dir)) {
        const m = name.match(/^(\d+)\.json$/);
        if (!m) continue;
        const n = Number(m[1]);
        if (n > max) {
          max = n;
          file = path.join(dir, name);
        }
      }
    } catch {}
    return file ? { number: max, file } : null;
  }

  function writeIterationFile(project, json) {
    const file = path.join(iterationDir(project), pad3(json.iteration) + ".json");
    writeJsonAtomic(file, json);
    return file;
  }

  function setIterationState(project, json, file) {
    state.iterations[project.id] = {
      latest: json.iteration,
      latestFile: path.relative(projectRoot(project), file).split(path.sep).join("/"),
      activePrompt: buildPrompt(json),
      kind: json.kind,
      summary: json.summary,
      updatedAt: nowIso(),
    };
  }

  function reconcileIterations(project) {
    const latest = latestIterationFile(project);
    if (!latest) {
      delete state.iterations[project.id];
      return;
    }
    const json = readJsonFile(latest.file);
    if (!json) return;
    const current = state.iterations[project.id];
    const rel = path.relative(projectRoot(project), latest.file).split(path.sep).join("/");
    if (!current || current.latest !== latest.number || current.latestFile !== rel) {
      state.iterations[project.id] = {
        latest: latest.number,
        latestFile: rel,
        activePrompt: buildPrompt(json),
        kind: json.kind || "iterate",
        summary: json.summary || { withData: [], withoutData: [] },
        updatedAt: json.createdAt || nowIso(),
      };
    } else {
      if (!current.activePrompt) current.activePrompt = buildPrompt(json);
      current.kind = json.kind || current.kind || "iterate";
      current.summary = json.summary || current.summary || { withData: [], withoutData: [] };
    }
  }

  /* --------------------------------------------------------------------- md */

  function reviewsFor(mockupIdValue) {
    return state.reviews[mockupIdValue] || null;
  }

  function verdictFor(mockupIdValue) {
    return reviewsFor(mockupIdValue)?.verdict || null;
  }

  // Feedback as the agent sees it: text plus an optional pinned location.
  function messagesFor(mockupIdValue) {
    return (reviewsFor(mockupIdValue)?.messages || []).map((msg) => (msg.pin ? { text: msg.text, pin: msg.pin } : { text: msg.text }));
  }

  function keepsFor(mockupIdValue) {
    return (reviewsFor(mockupIdValue)?.keeps || []).slice();
  }

  // Every keep-tag in a group, across all generations (keeps are references,
  // not a branch, so older generations count too).
  function keepsOfGroup(project, group) {
    const out = [];
    for (const m of Object.values(state.mockups)) {
      if (m.projectId !== project.id || m.groupId !== group.id) continue;
      for (const k of keepsFor(m.id)) {
        out.push({
          keepId: k.id,
          mockupId: m.id,
          variant: m.variant,
          generation: m.generation,
          file: path.join(projectRoot(project), m.file),
          label: k.label,
          ...(k.pin ? { pin: k.pin } : {}),
        });
      }
    }
    return out.sort((a, b) => a.generation - b.generation || String(a.variant).localeCompare(String(b.variant)));
  }

  function mockupRef(project, m, extra = {}) {
    return {
      id: m.id,
      groupId: m.groupId,
      variant: m.variant,
      generation: m.generation,
      file: path.join(projectRoot(project), m.file),
      verdict: verdictFor(m.id),
      messages: messagesFor(m.id),
      ...extra,
    };
  }

  function mockupsOfGeneration(projectId, groupId, generation) {
    return Object.values(state.mockups)
      .filter((m) => m.projectId === projectId && m.groupId === groupId && m.generation === generation)
      .sort((a, b) => String(a.variant).localeCompare(String(b.variant)));
  }

  function generationRecord(projectId, groupId, generation) {
    return state.generations[generationKey(projectId, groupId, generation)] || null;
  }

  function implementationQueue(project) {
    return projectGroups(project)
      .filter((group) => group.implementationMockupId && state.mockups[group.implementationMockupId])
      .map((group) => {
        const mockup = state.mockups[group.implementationMockupId];
        return {
          groupId: group.id,
          groupName: group.name,
          mockupId: mockup.id,
          variant: mockup.variant,
          title: mockup.title,
          file: mockup.file,
          fileAbs: path.join(projectRoot(project), mockup.file),
          url: projectMockupUrl(project, mockup),
          generation: mockup.generation,
          verdict: verdictFor(mockup.id),
          messages: messagesFor(mockup.id),
          keeps: keepsFor(mockup.id),
          notes: mockup.notes,
          queuedAt: group.queuedAt || null,
        };
      })
      .sort((a, b) => String(a.queuedAt || "").localeCompare(String(b.queuedAt || "")));
  }

  function writeProjectMd(project) {
    const lines = [];
    lines.push(`# ${project.name}`);
    lines.push("");
    lines.push(`- Project id: ${project.id}`);
    lines.push(`- Created: ${project.createdAt || ""}`);
    lines.push(`- Project root: ${projectRoot(project)}`);
    lines.push(`- Initial prompt: ${project.initialPrompt || ""}`);
    lines.push("");

    const queue = implementationQueue(project);
    if (queue.length) {
      lines.push("## Implementation queue");
      lines.push("");
      for (const item of queue) {
        lines.push(
          `- ${item.groupName} — ${item.variant} (${verdictString(item.verdict)}) — ${item.file}${item.queuedAt ? ` — queued ${item.queuedAt}` : ""}`
        );
      }
      lines.push("");
    }

    for (const group of projectGroups(project)) {
      lines.push(`## Group: ${group.name}`);
      lines.push("");
      const queuedMockup =
        group.implementationMockupId && state.mockups[group.implementationMockupId]
          ? state.mockups[group.implementationMockupId]
          : null;
      if (queuedMockup) {
        lines.push(
          `- Queued for implementation: ${queuedMockup.variant} (${verdictString(verdictFor(queuedMockup.id))})`
        );
        lines.push("");
      }
      const gens = Object.values(state.generations)
        .filter((g) => g.projectId === project.id && g.groupId === group.id)
        .sort((a, b) => a.index - b.index);
      if (!gens.length) {
        lines.push("_No generations yet._");
        lines.push("");
        continue;
      }
      for (const gen of gens) {
        const mockups = mockupsOfGeneration(project.id, group.id, gen.index);
        const winner = mockups.find((m) => m.winner) || null;
        const rated = mockups.filter((m) => verdictFor(m.id) != null);
        const decision = winner
          ? `winner ${winner.variant} (${verdictString(verdictFor(winner.id))})`
          : gen.mode === "fresh"
            ? "fresh"
            : rated.length
              ? "verdicts"
              : "none yet";
        lines.push(`### Generation ${gen.index} — ${gen.mode}`);
        lines.push(`- Decision: ${decision}`);
        lines.push(`- Mode: ${gen.mode}`);
        lines.push("");
        const shown = winner ? [winner] : mockups;
        for (const m of shown) {
          lines.push(`#### ${m.variant} — ${verdictString(verdictFor(m.id))}`);
          lines.push(`- Agent notes: ${m.notes || "—"}`);
          if (Array.isArray(m.changes) && m.changes.length) lines.push(`- Changes: ${m.changes.join("; ")}`);
          const keeps = keepsFor(m.id);
          if (keeps.length) lines.push(`- Keep: ${keeps.map((k) => k.label).join("; ")}`);
          const review = reviewsFor(m.id);
          if (review?.messages?.length) {
            lines.push("- Feedback:");
            for (const msg of review.messages) {
              lines.push(`  - ${msg.createdAt}: ${msg.text}${msg.pin ? ` [pinned at ${msg.pin.x},${msg.pin.y}${msg.pin.selector ? " " + msg.pin.selector : ""}]` : ""}`);
            }
          }
          lines.push("");
        }
        const hidden = mockups.filter((m) => m.hidden && (!winner || m.id !== winner.id));
        if (hidden.length) {
          lines.push(
            `- Hidden siblings: ${hidden.map((m) => `${m.variant} (${verdictString(verdictFor(m.id))})`).join(", ")}`
          );
          lines.push("");
        }
      }
    }

    lines.push("## Iteration log");
    lines.push("");
    const iterFiles = [];
    try {
      for (const name of fs.readdirSync(iterationDir(project))) {
        const m = name.match(/^(\d+)\.json$/);
        if (m) iterFiles.push({ n: Number(m[1]), file: path.join(iterationDir(project), name) });
      }
    } catch {}
    iterFiles.sort((a, b) => a.n - b.n);
    if (!iterFiles.length) {
      lines.push("- No iterations yet.");
    } else {
      for (const item of iterFiles) {
        const json = readJsonFile(item.file);
        if (!json) continue;
        const parts = (json.groups || []).filter((g) => g.hasData).map((g) => `${g.name} (${g.mode})`);
        const queuedNames = (json.groups || [])
          .filter((g) => g.mode === "queue")
          .map((g) => `${g.name}${g.queued?.variant ? ` (${g.queued.variant})` : ""}`);
        const skipped = (json.groups || [])
          .filter((g) => !g.hasData && g.mode !== "queue")
          .map((g) => g.name);
        const when = json.createdAt ? ` (${json.createdAt})` : "";
        let text = `- Iteration ${item.n}${when}: ${json.kind}`;
        if (json.kind === "initial") text += `, ${json.groups?.length || 0} groups`;
        else if (json.kind === "implementation") text += `, ${json.implementation?.length || 0} queued groups`;
        else if (parts.length) text += `: ${parts.join(", ")}`;
        if (queuedNames.length) text += `. Queued ${queuedNames.join(", ")}`;
        if (skipped.length) text += `. Skipped ${skipped.join(", ")} (no comments or reviews)`;
        lines.push(text + ".");
      }
    }
    lines.push("");
    lines.push("_This file is generated from state.json. Hand edits are overwritten._");
    lines.push("");

    const mdPath = projectMdPath(project);
    writeFileAtomic(mdPath, lines.join("\n"));
    project.mdFile = path.relative(rootDir, mdPath).split(path.sep).join("/");
    return mdPath;
  }

  /* ------------------------------------------------------------------- scan */

  // project.json is canonical for identity, groups, status, app path, rules and
  // per-group fidelity. Unknown fields already in the file are preserved.
  function projectJsonFor(project, groups) {
    let existing = {};
    try {
      existing = readJsonFile(projectJsonPath(project)) || {};
    } catch {}
    const out = {
      ...existing,
      schema: "mockup-hub/project@1",
      id: project.id,
      name: project.name,
      createdAt: project.createdAt || existing.createdAt || nowIso(),
      initialPrompt: project.initialPrompt || "",
      status: PROJECT_STATUSES.includes(project.status) ? project.status : "active",
      rules: Array.isArray(project.rules) ? project.rules : [],
      groups: groups.map((g, i) => {
        const stateGroup = state.groups[groupKey(project.id, g.id)];
        return {
          id: g.id,
          name: g.name,
          order: i,
          createdAt: g.createdAt || stateGroup?.createdAt || nowIso(),
          fidelity: cleanFidelity(g.fidelity || stateGroup?.fidelity),
        };
      }),
    };
    if (project.app?.path) out.app = { path: String(project.app.path) };
    else delete out.app;
    return out;
  }

  function writeProjectJson(project) {
    const groupList = projectGroups(project).map((g) => ({ id: g.id, name: g.name, createdAt: g.createdAt, fidelity: g.fidelity }));
    writeJsonAtomic(projectJsonPath(project), projectJsonFor(project, groupList));
  }

  // Copy project-level human decisions from project.json into state.
  function applyProjectJsonFields(project, projectJson) {
    project.status = PROJECT_STATUSES.includes(projectJson.status) ? projectJson.status : project.status || "active";
    project.app = projectJson.app?.path ? { path: String(projectJson.app.path) } : null;
    project.rules = (Array.isArray(projectJson.rules) ? projectJson.rules : [])
      .filter((r) => r && String(r.text || "").trim())
      .map((r) => ({
        id: String(r.id || "rule_" + sha(`${r.groupId || ""}|${r.text}`)),
        text: String(r.text).trim(),
        groupId: r.groupId ? String(r.groupId) : null,
        createdAt: r.createdAt || project.createdAt || "",
      }));
  }

  function recalcGroup(projectId, group) {
    const gens = Object.values(state.generations)
      .filter((g) => g.projectId === projectId && g.groupId === group.id)
      .sort((a, b) => a.index - b.index);
    const withMockups = gens.filter((g) => mockupsOfGeneration(projectId, group.id, g.index).length > 0);
    for (const gen of gens) {
      if (!withMockups.includes(gen)) delete state.generations[gen.key];
    }
    // Generation 0 holds the current-app baseline; it is never "latest".
    const real = withMockups.filter((g) => g.index >= 1);
    const latest = real[real.length - 1] || null;
    group.latestGeneration = latest ? latest.index : 0;
    const baseline = mockupsOfGeneration(projectId, group.id, 0)[0] || null;
    group.baselineMockupId = baseline ? baseline.id : null;
    group.nextGeneration = group.latestGeneration + 1;
    if (group.baseMockupId && !state.mockups[group.baseMockupId]) group.baseMockupId = null;
    if (group.referenceMockupId && !state.mockups[group.referenceMockupId]) group.referenceMockupId = null;
    group.ratingContextIds = (group.ratingContextIds || []).filter((id) => state.mockups[id]);
    if (group.seenGeneration > group.latestGeneration) group.seenGeneration = group.latestGeneration;
    if (group.implementationMockupId && !state.mockups[group.implementationMockupId]) {
      group.implementationMockupId = null;
      group.queuedAt = null;
      group.hibernated = false;
    }
  }

  function scan(force = false) {
    if (!force && Date.now() - lastScan < 1500) return { added: 0, updated: 0, removed: 0 };
    const before = JSON.stringify(state);
    let added = 0;
    let updated = 0;
    let removed = 0;
    const dirtyProjects = new Set();

    fs.mkdirSync(projectsDir, { recursive: true });
    const dirs = listProjectDirs();
    const seenProjects = new Set();

    for (const { slug, root, projectJson } of dirs) {
      const projectId = String(projectJson.id || slug);
      seenProjects.add(projectId);

      let project = state.projects[projectId];
      if (!project) {
        project = state.projects[projectId] = {
          id: projectId,
          name: String(projectJson.name || projectId),
          slug,
          root: `projects/${slug}`,
          initialPrompt: String(projectJson.initialPrompt || ""),
          groups: [],
          createdAt: projectJson.createdAt || nowIso(),
        };
      }
      project.slug = slug;
      project.root = `projects/${slug}`;
      project.name = String(projectJson.name || project.name || projectId);
      project.initialPrompt = String(projectJson.initialPrompt ?? project.initialPrompt ?? "");
      project.createdAt = project.createdAt || projectJson.createdAt || nowIso();
      applyProjectJsonFields(project, projectJson);
      const warnings = [];
      try {
        fs.mkdirSync(path.join(root, "assets"), { recursive: true });
      } catch {}

      const pgroups = normalizeGroupList(projectJson.groups || []);
      const groupsRoot = path.join(root, "groups");
      let extraGroups = false;
      if (isDir(groupsRoot)) {
        for (const entry of fs.readdirSync(groupsRoot, { withFileTypes: true })) {
          if (entry.name.startsWith(".")) continue;
          if (!entry.isDirectory()) {
            warnings.push({ kind: "stray-file", path: `groups/${entry.name}`, message: `Stray file in groups/: ${entry.name} (move shared files to assets/)` });
            continue;
          }
          if (!pgroups.some((g) => g.id === entry.name)) {
            pgroups.push({ id: entry.name, name: prettifyId(entry.name), order: pgroups.length, createdAt: nowIso() });
            extraGroups = true;
          }
        }
      }

      const groupIds = new Set(pgroups.map((g) => g.id));
      for (const existing of projectGroups(project)) {
        if (!groupIds.has(existing.id)) {
          removeGroup(projectId, existing.id);
          removed++;
        }
      }
      for (const g of pgroups) ensureGroup(projectId, g);
      project.groups = pgroups.map((g) => g.id);

      if (extraGroups || !isFile(path.join(root, "project.json"))) {
        writeJsonAtomic(path.join(root, "project.json"), projectJsonFor(project, pgroups));
        dirtyProjects.add(projectId);
      }

      for (const pgroup of pgroups) {
        const group = state.groups[groupKey(projectId, pgroup.id)];
        if (!group) continue;
        const gRoot = path.join(groupsRoot, pgroup.id);
        const seen = new Set();
        if (!isDir(gRoot)) {
          // No folder for this group: remove any stale mockups for it.
          for (const m of Object.values(state.mockups)) {
            if (m.projectId === projectId && m.groupId === pgroup.id) {
              delete state.mockups[m.id];
              delete state.reviews[m.id];
              removed++;
            }
          }
          recalcGroup(projectId, group);
          continue;
        }

        for (const entry of fs.readdirSync(gRoot, { withFileTypes: true })) {
          if (entry.name.startsWith(".")) continue;
          const where = `groups/${pgroup.id}/${entry.name}`;
          if (!entry.isDirectory()) {
            warnings.push({ kind: "stray-file", path: where, groupId: pgroup.id, message: `Stray file outside a gen-NNN folder: ${where}` });
          } else if (!/^gen-\d+$/i.test(entry.name)) {
            warnings.push({ kind: "odd-folder", path: where, groupId: pgroup.id, message: `Folder is not named gen-NNN: ${where}` });
          }
        }

        const files = htmlFiles(gRoot);
        for (const file of files) {
          const sidecar = sidecarFor(file);
          const relFile = path.relative(root, file).split(path.sep).join("/");
          if (!isFile(sidecar)) {
            warnings.push({ kind: "no-sidecar", path: relFile, groupId: pgroup.id, message: `HTML has no sidecar JSON (ignored): ${relFile}` });
            continue; // sidecar is required
          }
          const meta = readJsonFile(sidecar);
          if (!meta) {
            warnings.push({ kind: "bad-sidecar", path: relFile, groupId: pgroup.id, message: `Sidecar JSON does not parse (ignored): ${relFile.replace(/\.html?$/i, ".json")}` });
            continue;
          }
          const rel = relFile;
          const genDir = path.relative(gRoot, path.dirname(file)).split(path.sep)[0] || "";
          const genMatch = genDir.match(/^gen-(\d+)$/i);
          const generation = num(meta.generation) ?? (genMatch ? Number(genMatch[1]) : null) ?? 1;
          if (genMatch && Number(genMatch[1]) !== generation) {
            warnings.push({
              kind: "generation-mismatch",
              path: rel,
              groupId: pgroup.id,
              message: `Sidecar says generation ${generation} but the file is in ${genDir}: ${rel}`,
            });
          }
          const variant = String(meta.variant || path.basename(file).replace(/\.html?$/i, ""));
          const isBaseline = generation === 0 || meta.baseline === true;
          const mode = isBaseline
            ? "baseline"
            : MODES.has(meta.mode) ? String(meta.mode) : generation === 1 ? "initial" : "fresh";
          const changes = Array.isArray(meta.changes)
            ? meta.changes.map((c) => String(c).trim()).filter(Boolean).slice(0, 30)
            : [];
          const iteration = num(meta.iteration) ?? Math.max(0, generation - 1);
          const id = mockupId(projectId, pgroup.id, generation, variant);
          seen.add(id);

          const gkey = generationKey(projectId, pgroup.id, generation);
          let gen = state.generations[gkey];
          if (!gen) {
            gen = state.generations[gkey] = {
              key: gkey,
              projectId,
              groupId: pgroup.id,
              index: generation,
              iteration,
              mode,
              baseMockupId: meta.parentMockupId || null,
              sourceMockupIds: Array.isArray(meta.sourceMockupIds) ? meta.sourceMockupIds.slice() : [],
              hiddenMockupIds: [],
              createdAt: meta.createdAt || nowIso(),
            };
          } else {
            gen.mode = mode;
            gen.iteration = iteration;
            if (meta.parentMockupId) gen.baseMockupId = String(meta.parentMockupId);
            if (Array.isArray(meta.sourceMockupIds)) gen.sourceMockupIds = meta.sourceMockupIds.slice();
          }

          const stat = fs.statSync(file);
          const mtime = stat.mtimeMs;
          const existing = state.mockups[id];
          if (!existing) {
            state.mockups[id] = {
              id,
              projectId,
              groupId: pgroup.id,
              groupKey: groupKey(projectId, pgroup.id),
              generation,
              iteration,
              variant,
              title: String(meta.title || `${pgroup.name} · iteration ${iteration} ${variant}`),
              file: rel,
              agent: String(meta.agent || "unknown"),
              notes: String(meta.notes || ""),
              changes,
              baseline: isBaseline,
              mode,
              parentId: meta.parentMockupId ? String(meta.parentMockupId) : null,
              sourceMockupIds: Array.isArray(meta.sourceMockupIds) ? meta.sourceMockupIds.slice() : [],
              hidden: false,
              winner: false,
              createdAt: meta.createdAt || new Date(mtime).toISOString(),
              updatedAt: nowIso(),
              mtime,
            };
            added++;
          } else if (existing.mtime !== mtime) {
            existing.mtime = mtime;
            existing.title = String(meta.title || existing.title);
            existing.agent = String(meta.agent || existing.agent);
            existing.notes = String(meta.notes || "");
            existing.changes = changes;
            existing.baseline = isBaseline;
            existing.mode = mode;
            existing.file = rel;
            existing.iteration = iteration;
            existing.generation = generation;
            existing.parentId = meta.parentMockupId ? String(meta.parentMockupId) : existing.parentId;
            existing.sourceMockupIds = Array.isArray(meta.sourceMockupIds)
              ? meta.sourceMockupIds.slice()
              : existing.sourceMockupIds;
            existing.updatedAt = nowIso();
            updated++;
          }
        }

        for (const m of Object.values(state.mockups)) {
          if (m.projectId !== projectId || m.groupId !== pgroup.id) continue;
          if (seen.has(m.id)) continue;
          const abs = path.join(root, m.file);
          if (!isFile(abs) || !isFile(sidecarFor(abs))) {
            delete state.mockups[m.id];
            delete state.reviews[m.id];
            removed++;
          }
        }

        recalcGroup(projectId, group);
        dirtyProjects.add(projectId);
      }

      // Sync closedTabs derived from group hibernation.
      state.closedTabs[projectId] = projectGroups(project)
        .filter((g) => g.hibernated)
        .map((g) => g.id);

      project.warnings = warnings;
      reconcileIterations(project);
      dirtyProjects.add(projectId);
    }

    // Drop projects whose project.json disappeared.
    for (const [id, project] of Object.entries(state.projects)) {
      if (seenProjects.has(id)) continue;
      if (isDir(projectRoot(project))) continue;
      for (const groupId of project.groups || []) removeGroup(id, groupId);
      delete state.projects[id];
      delete state.iterations[id];
      delete state.closedTabs[id];
      removed++;
    }

    // Prune dangling review / winner pointers.
    for (const [id, review] of Object.entries(state.reviews)) {
      if (!state.mockups[id]) delete state.reviews[id];
      else review.messages = Array.isArray(review.messages) ? review.messages : [];
    }
    for (const gen of Object.values(state.generations)) {
      gen.hiddenMockupIds = (gen.hiddenMockupIds || []).filter((id) => state.mockups[id]);
      if (gen.baseMockupId && !state.mockups[gen.baseMockupId]) gen.baseMockupId = null;
      gen.sourceMockupIds = (gen.sourceMockupIds || []).filter((id) => state.mockups[id]);
    }

    const changed = JSON.stringify(state) !== before;
    if (changed) {
      for (const projectId of dirtyProjects) {
        const project = state.projects[projectId];
        if (project) writeProjectMd(project);
      }
      saveState();
    }
    lastScan = Date.now();
    return { added, updated, removed };
  }

  /* ------------------------------------------------------------------ views */

  function mockupView(project, m) {
    const review = reviewsFor(m.id);
    return {
      id: m.id,
      projectId: m.projectId,
      groupId: m.groupId,
      generation: m.generation,
      iteration: m.iteration,
      variant: m.variant,
      title: m.title,
      url: projectMockupUrl(project, m),
      file: m.file,
      notes: m.notes,
      agent: m.agent,
      parentId: m.parentId || null,
      sourceMockupIds: m.sourceMockupIds || [],
      hidden: Boolean(m.hidden),
      winner: Boolean(m.winner),
      baseline: Boolean(m.baseline),
      mode: m.mode || null,
      changes: Array.isArray(m.changes) ? m.changes.slice() : [],
      verdict: review?.verdict || null,
      legacyStars: review?.legacyStars ?? null,
      messages: (review?.messages || []).slice(),
      keeps: (review?.keeps || []).slice(),
      feedbackCount: review?.messages?.length || 0,
      createdAt: m.createdAt,
    };
  }

  function projectMockupUrl(project, m) {
    const rel = String(m.file)
      .split("/")
      .map((segment) => encodeURIComponent(segment))
      .join("/");
    return `/projects/${encodeURIComponent(project.slug)}/${rel}`;
  }

  function generationView(project, group, gen) {
    const mockups = mockupsOfGeneration(project.id, group.id, gen.index).map((m) => mockupView(project, m));
    const winner = mockups.find((m) => m.winner) || null;
    return {
      key: gen.key,
      index: gen.index,
      iteration: gen.iteration,
      mode: gen.mode,
      baseMockupId: gen.baseMockupId || null,
      sourceMockupIds: gen.sourceMockupIds || [],
      hiddenMockupIds: (gen.hiddenMockupIds || []).filter((id) => mockups.some((m) => m.id === id)),
      createdAt: gen.createdAt,
      winnerId: winner ? winner.id : null,
      mockups,
    };
  }

  function groupView(project, group) {
    const generations = Object.values(state.generations)
      .filter((g) => g.projectId === project.id && g.groupId === group.id)
      .sort((a, b) => a.index - b.index)
      .map((gen) => generationView(project, group, gen))
      .filter((gen) => gen.mockups.length > 0);
    const baselineGen = generations.find((g) => g.index === 0) || null;
    const realGens = generations.filter((g) => g.index >= 1);
    const latest = realGens[realGens.length - 1] || null;
    const implicit = implicitBaseOf(group);
    return {
      key: group.key,
      id: group.id,
      projectId: project.id,
      name: group.name,
      order: group.order,
      hibernated: Boolean(group.hibernated),
      seenGeneration: group.seenGeneration || 0,
      latestGeneration: group.latestGeneration || 0,
      nextGeneration: group.nextGeneration || 1,
      generationCount: realGens.length,
      baseMockupId: group.baseMockupId || null,
      // What the human pinned to compare against; null = the page suggests one.
      referenceMockupId: group.referenceMockupId || null,
      ratingContextIds: group.ratingContextIds || [],
      implementationMockupId: group.implementationMockupId || null,
      queuedForImplementation: Boolean(group.implementationMockupId && state.mockups[group.implementationMockupId]),
      queuedAt: group.queuedAt || null,
      unread: Boolean(group.hibernated && group.latestGeneration > (group.seenGeneration || 0)),
      latestWinnerId: latest?.winnerId || null,
      // The winner, or the sole mockup of a one-variant latest generation.
      effectiveBaseId: implicit ? implicit.id : null,
      implicitBase: Boolean(implicit && !implicit.winner),
      baseline: baselineGen?.mockups[0] || null,
      fidelity: group.fidelity || "free",
      seedSourceIds: (group.seedSourceIds || []).filter((id) => state.mockups[id]),
      keepCount: keepsOfGroup(project, group).length,
      mockupCount: realGens.reduce((n, g) => n + g.mockups.length, 0),
      generations: realGens,
    };
  }

  function promptView(project) {
    const iteration = state.iterations[project.id];
    if (!iteration) return null;
    const latestFile = iteration.latestFile
      ? path.join(projectRoot(project), iteration.latestFile)
      : null;
    return {
      iteration: iteration.latest,
      kind: iteration.kind || "iterate",
      file: iteration.latestFile || null,
      fileAbs: latestFile,
      mdFile: projectMdRel(project),
      prompt: iteration.activePrompt || "",
      summary: iteration.summary || { withData: [], withoutData: [], queued: [] },
      updatedAt: iteration.updatedAt || null,
      // false until the agent registers a mockup against this iteration; while
      // false, saving the plan again rewrites the same NNN.json.
      consumed: iterationConsumed(project, iteration.latest),
      replaceable:
        (iteration.kind === "iterate" || iteration.kind === "project-fresh") &&
        !iterationConsumed(project, iteration.latest),
    };
  }

  function iterationConsumed(project, number) {
    if (!Number.isInteger(number)) return false;
    return Object.values(state.mockups).some((m) => m.projectId === project.id && m.iteration === number);
  }

  function projectView(project) {
    const groups = projectGroups(project);
    const groupViews = groups.map((g) => groupView(project, g));
    const implementation = implementationQueue(project);
    const prompt = promptView(project);
    let last = project.createdAt || "";
    const bump = (t) => {
      if (t && String(t) > last) last = String(t);
    };
    for (const g of groupViews) {
      bump(g.queuedAt);
      for (const gen of g.generations) {
        for (const m of gen.mockups) {
          bump(m.createdAt);
          bump(state.reviews[m.id]?.updatedAt);
        }
      }
    }
    bump(prompt?.updatedAt);
    return {
      id: project.id,
      name: project.name,
      slug: project.slug || project.id,
      root: project.root || `projects/${project.slug || project.id}`,
      rootAbs: projectRoot(project),
      initialPrompt: project.initialPrompt || "",
      createdAt: project.createdAt || null,
      mdFile: projectMdRel(project),
      lastActivityAt: last || null,
      groupCount: groupViews.filter((g) => !g.hibernated && !g.queuedForImplementation).length,
      mockupCount: groupViews.reduce((n, g) => n + g.mockupCount, 0),
      queuedCount: implementation.length,
      groups: groupViews,
      implementation,
      prompt,
      hibernated: groups.filter((g) => g.hibernated).map((g) => g.id),
      status: PROJECT_STATUSES.includes(project.status) ? project.status : "active",
      app: project.app?.path ? { path: project.app.path } : null,
      rules: (project.rules || []).slice(),
      warnings: (project.warnings || []).slice(),
    };
  }

  function snapshot() {
    scan(false);
    const projects = Object.values(state.projects)
      .map((p) => projectView(p))
      .sort((a, b) => String(a.name).localeCompare(String(b.name)));
    const groups = projects.flatMap((p) => p.groups);
    const mockups = groups.flatMap((g) => g.generations.flatMap((gen) => gen.mockups));
    return {
      title: config.title,
      port: config.port,
      api: API_VERSION,
      now: nowIso(),
      projects,
      counts: {
        projects: projects.length,
        groups: groups.length,
        mockups: mockups.length,
        unreviewed: mockups.filter((m) => m.verdict == null).length,
        feedback: mockups.reduce((n, m) => n + m.feedbackCount, 0),
        queued: projects.reduce((n, p) => n + p.implementation.length, 0),
      },
    };
  }

  /* -------------------------------------------------------------- operations */

  function requireProject(projectId) {
    const project = findProjectAny(projectId);
    if (!project) throw new Error(`project not found: ${projectId}`);
    return project;
  }

  function requireGroup(project, groupId) {
    const group = state.groups[groupKey(project.id, groupId)];
    if (!group) throw new Error(`group not found: ${groupId}`);
    return group;
  }

  function requireMockup(mockupIdValue) {
    const m = state.mockups[mockupIdValue];
    if (!m) throw new Error(`mockup not found: ${mockupIdValue}`);
    const project = requireProject(m.projectId);
    const group = requireGroup(project, m.groupId);
    return { m, project, group };
  }

  function latestGenIndex(group) {
    return group.latestGeneration || 0;
  }

  function latestGenerationMockups(group) {
    return Number.isInteger(group.latestGeneration) && group.latestGeneration > 0
      ? mockupsOfGeneration(group.projectId, group.id, group.latestGeneration)
      : [];
  }

  function winnerOf(group) {
    return latestGenerationMockups(group).find((m) => m.winner) || null;
  }

  // The picked winner, or the only mockup of a one-variant latest generation
  // (a quick fix needs no pick click before the next step).
  function implicitBaseOf(group) {
    const latest = latestGenerationMockups(group);
    return latest.find((m) => m.winner) || (latest.length === 1 ? latest[0] : null);
  }

  /* --------------------------------------------------------- plan helpers */

  const budgetObj = (id) => ({ id, meaning: CHANGE_BUDGETS[id] });
  const fidelityObj = (id) => ({ id, meaning: FIDELITY[id] });

  function assetsRel(project, targetDir) {
    return path.relative(targetDir, assetsDir(project)).split(path.sep).join("/") + "/";
  }

  function baselineRequired(project, groupId) {
    const dir = path.join(projectRoot(project), "groups", groupId, "gen-000");
    return {
      required: true,
      variant: "current",
      targetDir: dir,
      file: path.join(dir, "current.html"),
      instructions:
        "Replicate the CURRENT app UI for this group as faithfully as you can from the app source (same layout, copy, controls, colors). No redesign. Register it with registration.baselineCommand before generating variants.",
    };
  }

  function baselineRef(project, group) {
    const m = group.baselineMockupId ? state.mockups[group.baselineMockupId] : null;
    return m ? { id: m.id, file: path.join(projectRoot(project), m.file), messages: messagesFor(m.id) } : null;
  }

  function referencesFor(project, group, ids) {
    const out = [];
    for (const id of Array.isArray(ids) ? ids : []) {
      if (String(id) === group.id) continue;
      const other = state.groups[groupKey(project.id, String(id))];
      if (!other) throw new Error(`reference group not found: ${id}`);
      const m =
        (other.implementationMockupId && state.mockups[other.implementationMockupId]) || implicitBaseOf(other);
      if (!m) throw new Error(`"${other.name}" has no winner or queued mockup to reference`);
      out.push(mockupRef(project, m, { groupName: other.name }));
    }
    return out;
  }

  function nextRevisionVariant(variant) {
    const m = String(variant).match(/^(.*?)r(\d+)$/);
    return m && m[1] ? `${m[1]}r${Number(m[2]) + 1}` : `${variant}r2`;
  }

  /* ------------------------------------------------------------- projects */

  function createProject({ name, id, groups, initialPrompt, appPath, variantCount } = {}) {
    const cleanName = String(name || "").trim();
    if (!cleanName) throw new Error("name is required");
    const explicitId = id ? slugify(id, "project") : null;
    let projectId = explicitId || slugify(cleanName, "project");
    if (explicitId && (state.projects[projectId] || isDir(path.join(projectsDir, projectId)))) {
      throw new Error(`project already exists: ${projectId}`);
    }
    if (!explicitId) {
      let n = 2;
      while (state.projects[projectId] || isDir(path.join(projectsDir, projectId))) {
        projectId = `${slugify(cleanName, "project")}-${n++}`;
      }
    }
    const count = cleanVariantCount(variantCount);

    const groupList = normalizeGroupList(
      typeof groups === "string" ? groups.split(",") : Array.isArray(groups) ? groups : []
    );
    const cleanApp = String(appPath || "").trim();
    const project = {
      id: projectId,
      name: cleanName,
      slug: projectId,
      root: `projects/${projectId}`,
      initialPrompt: String(initialPrompt || ""),
      groups: groupList.map((g) => g.id),
      status: "active",
      rules: [],
      app: cleanApp ? { path: cleanApp } : null,
      createdAt: nowIso(),
    };
    fs.mkdirSync(projectRoot(project), { recursive: true });
    fs.mkdirSync(iterationDir(project), { recursive: true });
    fs.mkdirSync(assetsDir(project), { recursive: true });
    state.projects[projectId] = project;
    for (const g of groupList) ensureGroup(projectId, g);
    writeProjectJson(project);

    const entries = groupList.map((g) => {
      const targetDir = path.join(projectRoot(project), "groups", g.id, "gen-001");
      return {
        id: g.id,
        name: g.name,
        mode: "initial",
        hasData: true,
        targetGeneration: 1,
        currentGeneration: 0,
        targetDir,
        variantCount: count,
        changeBudget: budgetObj("free"),
        fidelity: fidelityObj(cleanFidelity(g.fidelity)),
        rules: rulesFor(project, g.id),
        assetsRelative: assetsRel(project, targetDir),
        baseline: project.app ? baselineRequired(project, g.id) : null,
        currentMockups: [],
        notes: [],
      };
    });
    const json = buildIterationJson({
      project,
      kind: "initial",
      iteration: 0,
      entries,
    });
    json.createdAt = nowIso();
    const file = writeIterationFile(project, json);
    setIterationState(project, json, file);
    writeProjectMd(project);
    recordEvent("project.create", { projectId, groups: groupList.length, variantCount: count, app: Boolean(project.app) });
    saveState();
    return snapshot();
  }

  // PATCH: any of { name, status, appPath }.
  function updateProject(projectId, body = {}) {
    let snap = null;
    if (body.name !== undefined) snap = renameProject(projectId, body.name);
    if (body.status !== undefined) snap = setProjectStatus(projectId, body.status);
    if (body.appPath !== undefined) snap = setProjectApp(projectId, body.appPath);
    if (!snap) throw new Error("nothing to update: pass name, status, or appPath");
    return snap;
  }

  function renameProject(projectId, name) {
    const project = requireProject(projectId);
    const cleanName = String(name || "").trim();
    if (!cleanName) throw new Error("name is required");
    const oldMd = projectMdPath(project);
    project.name = cleanName;
    writeProjectJson(project);
    writeProjectMd(project);
    if (oldMd !== projectMdPath(project) && isFile(oldMd)) {
      try {
        fs.unlinkSync(oldMd);
      } catch {}
    }
    recordEvent("project.rename", { projectId, name: cleanName });
    saveState();
    return snapshot();
  }

  function setProjectStatus(projectId, status, { auto = false } = {}) {
    const project = requireProject(projectId);
    const next = String(status || "");
    if (!PROJECT_STATUSES.includes(next)) throw new Error(`status must be one of ${PROJECT_STATUSES.join(", ")}`);
    if (project.status !== next) {
      project.status = next;
      writeProjectJson(project);
      recordEvent("project.status", { projectId: project.id, status: next, auto });
    }
    if (auto) return null;
    saveState();
    return snapshot();
  }

  function setProjectApp(projectId, appPath) {
    const project = requireProject(projectId);
    const clean = String(appPath || "").trim();
    project.app = clean ? { path: clean } : null;
    writeProjectJson(project);
    recordEvent("project.app", { projectId: project.id, app: clean || null });
    saveState();
    return snapshot();
  }

  /* ---------------------------------------------------------------- rules */

  function addRule(projectId, { text, groupId } = {}) {
    const project = requireProject(projectId);
    const clean = String(text || "").trim();
    if (!clean) throw new Error("rule text is required");
    if (clean.length > 1000) throw new Error("rule is too long");
    const scope = groupId ? requireGroup(project, String(groupId)).id : null;
    project.rules = Array.isArray(project.rules) ? project.rules : [];
    const rule = { id: newId("rule"), text: clean, groupId: scope, createdAt: nowIso() };
    project.rules.push(rule);
    writeProjectJson(project);
    writeProjectMd(project);
    recordEvent("rule.add", { projectId: project.id, groupId: scope, ruleId: rule.id, text: clean });
    saveState();
    return snapshot();
  }

  function removeRule(projectId, ruleId) {
    const project = requireProject(projectId);
    const before = (project.rules || []).length;
    project.rules = (project.rules || []).filter((r) => r.id !== String(ruleId));
    if (project.rules.length === before) throw new Error(`rule not found: ${ruleId}`);
    writeProjectJson(project);
    writeProjectMd(project);
    recordEvent("rule.remove", { projectId: project.id, ruleId: String(ruleId) });
    saveState();
    return snapshot();
  }

  /* --------------------------------------------------------------- groups */

  function addGroup(projectId, name, { sourceMockupIds } = {}) {
    const project = requireProject(projectId);
    const cleanName = String(name || "").trim();
    if (!cleanName) throw new Error("name is required");
    const sources = [...new Set((Array.isArray(sourceMockupIds) ? sourceMockupIds : []).map(String))];
    for (const id of sources) {
      const m = state.mockups[id];
      if (!m || m.projectId !== project.id) throw new Error(`source mockup not found in this project: ${id}`);
    }
    const base = slugify(cleanName, "group");
    let id = base;
    let n = 2;
    while (state.groups[groupKey(projectId, id)]) id = `${base}-${n++}`;
    const group = ensureGroup(project.id, { id, name: cleanName, order: projectGroups(project).length });
    group.seedSourceIds = sources;
    project.groups = [...(project.groups || []), id];
    fs.mkdirSync(path.join(projectRoot(project), "groups", id), { recursive: true });
    writeProjectJson(project);
    writeProjectMd(project);
    recordEvent("group.add", { projectId: project.id, groupId: id, sources });
    saveState();
    return snapshot();
  }

  function setGroupFidelity(projectId, groupId, fidelity) {
    const project = requireProject(projectId);
    const group = requireGroup(project, groupId);
    const next = String(fidelity || "");
    if (!FIDELITY[next]) throw new Error(`fidelity must be one of ${Object.keys(FIDELITY).join(", ")}`);
    group.fidelity = next;
    writeProjectJson(project);
    recordEvent("group.fidelity", { projectId: project.id, groupId: group.id, fidelity: next });
    saveState();
    return snapshot();
  }

  // Pin the mockup this group's designs are compared against. It stays pinned
  // when new generations arrive. Null goes back to the suggested one.
  function setGroupReference(projectId, groupId, mockupIdValue = null) {
    const project = requireProject(projectId);
    const group = requireGroup(project, groupId);
    const id = mockupIdValue ? String(mockupIdValue) : null;
    if (id) {
      const m = state.mockups[id];
      if (!m || m.projectId !== project.id || m.groupId !== group.id) {
        throw new Error(`mockup not found in group "${group.name}"`);
      }
    }
    group.referenceMockupId = id;
    recordEvent("group.reference", { projectId: project.id, groupId: group.id, mockupId: id });
    saveState();
    return snapshot();
  }

  function hibernateGroup(projectId, groupId) {
    const project = requireProject(projectId);
    const group = requireGroup(project, groupId);
    group.hibernated = true;
    group.seenGeneration = group.latestGeneration || 0;
    state.closedTabs[projectId] = projectGroups(project)
      .filter((g) => g.hibernated)
      .map((g) => g.id);
    writeProjectMd(project);
    recordEvent("group.hibernate", { projectId, groupId });
    saveState();
    return snapshot();
  }

  function restoreGroup(projectId, groupId) {
    const project = requireProject(projectId);
    const group = requireGroup(project, groupId);
    const wasQueued = Boolean(group.implementationMockupId);
    group.hibernated = false;
    group.seenGeneration = group.latestGeneration || 0;
    group.implementationMockupId = null;
    group.queuedAt = null;
    state.closedTabs[projectId] = projectGroups(project)
      .filter((g) => g.hibernated)
      .map((g) => g.id);
    writeProjectMd(project);
    recordEvent("group.restore", { projectId, groupId, wasQueued });
    saveState();
    return snapshot();
  }

  /* -------------------------------------------------------------- reviews */

  function reviewOf(id) {
    return state.reviews[id] || (state.reviews[id] = freshReview());
  }

  function mockupEventData(m) {
    return { projectId: m.projectId, groupId: m.groupId, generation: m.generation, mockupId: m.id };
  }

  function setVerdict(mockupIdValue, verdict) {
    const { m, project } = requireMockup(mockupIdValue);
    if (m.baseline) throw new Error("the current-app baseline is a reference; it takes feedback, not a verdict");
    const review = reviewOf(m.id);
    review.verdict = cleanVerdict(verdict);
    review.updatedAt = nowIso();
    writeProjectMd(project);
    recordEvent("verdict", { ...mockupEventData(m), verdict: review.verdict });
    saveState();
    return snapshot();
  }

  // Back-compat for old clients: 1–5 stars map onto a verdict.
  function setRating(mockupIdValue, stars) {
    if (stars === null || stars === undefined || Number(stars) === 0) return setVerdict(mockupIdValue, null);
    const n = Number(stars);
    if (!Number.isInteger(n) || n < 1 || n > 5) throw new Error("stars must be 1–5");
    return setVerdict(mockupIdValue, starsToVerdict(n));
  }

  function addFeedback(mockupIdValue, text, pin = null) {
    const { m, project } = requireMockup(mockupIdValue);
    const clean = String(text || "").trim();
    if (!clean) throw new Error("text is required");
    if (clean.length > 4000) throw new Error("feedback is too long");
    const review = reviewOf(m.id);
    const message = { id: newId("msg"), text: clean, createdAt: nowIso() };
    const cleanP = cleanPin(pin);
    if (cleanP) message.pin = cleanP;
    review.messages.push(message);
    review.updatedAt = nowIso();
    writeProjectMd(project);
    recordEvent("feedback", { ...mockupEventData(m), text: clean, ...(cleanP ? { pin: cleanP } : {}) });
    saveState();
    return snapshot();
  }

  function addKeep(mockupIdValue, { label, pin } = {}) {
    const { m, project } = requireMockup(mockupIdValue);
    const clean = String(label || "").trim();
    if (!clean) throw new Error("say what to keep");
    if (clean.length > 300) throw new Error("keep label is too long");
    const review = reviewOf(m.id);
    const keep = { id: newId("keep"), label: clean, createdAt: nowIso() };
    const cleanP = cleanPin(pin);
    if (cleanP) keep.pin = cleanP;
    review.keeps.push(keep);
    review.updatedAt = nowIso();
    writeProjectMd(project);
    recordEvent("keep.add", { ...mockupEventData(m), keepId: keep.id, label: clean });
    saveState();
    return snapshot();
  }

  function removeKeep(mockupIdValue, keepId) {
    const { m, project } = requireMockup(mockupIdValue);
    const review = reviewOf(m.id);
    const before = review.keeps.length;
    review.keeps = review.keeps.filter((k) => k.id !== String(keepId));
    if (review.keeps.length === before) throw new Error(`keep not found: ${keepId}`);
    review.updatedAt = nowIso();
    writeProjectMd(project);
    recordEvent("keep.remove", { ...mockupEventData(m), keepId: String(keepId) });
    saveState();
    return snapshot();
  }

  /* -------------------------------------------------------------- winners */

  function pickWinner(mockupIdValue) {
    const { m, project, group } = requireMockup(mockupIdValue);
    if (m.baseline) throw new Error("the current-app baseline can't be picked");
    if (m.generation !== group.latestGeneration) {
      throw new Error("decisions are locked once a newer generation exists");
    }
    const gen = generationRecord(project.id, group.id, m.generation);
    const siblings = mockupsOfGeneration(project.id, group.id, m.generation);
    for (const other of siblings) {
      other.winner = other.id === m.id;
      other.hidden = other.id !== m.id;
      other.updatedAt = nowIso();
    }
    if (gen) gen.hiddenMockupIds = siblings.filter((x) => x.id !== m.id).map((x) => x.id);
    group.baseMockupId = m.id;
    writeProjectMd(project);
    recordEvent("pick", { mockupId: m.id, projectId: project.id, groupId: group.id, generation: m.generation });
    saveState();
    return snapshot();
  }

  // Undo a pick: clear the winner and unhide its siblings.
  function unpickWinner(mockupIdValue) {
    const { m, project, group } = requireMockup(mockupIdValue);
    if (m.generation !== group.latestGeneration) {
      throw new Error("decisions are locked once a newer generation exists");
    }
    if (group.implementationMockupId) {
      throw new Error("can't unpick while the group is queued for implementation; unqueue it first");
    }
    if (!m.winner) throw new Error("mockup must be the picked winner to unpick it");
    const gen = generationRecord(project.id, group.id, m.generation);
    for (const other of mockupsOfGeneration(project.id, group.id, m.generation)) {
      other.winner = false;
      other.hidden = false;
      other.updatedAt = nowIso();
    }
    if (gen) gen.hiddenMockupIds = [];
    if (group.baseMockupId === m.id) group.baseMockupId = null;
    writeProjectMd(project);
    recordEvent("unpick", { mockupId: m.id, projectId: project.id, groupId: group.id, generation: m.generation });
    saveState();
    return snapshot();
  }

  function applyQueueToGroup(project, group, mockup) {
    if (!mockup || mockup.projectId !== project.id || mockup.groupId !== group.id) {
      throw new Error(`mockup not found in group "${group.name}"`);
    }
    if (mockup.baseline) throw new Error("the current-app baseline can't be queued");
    if (mockup.generation !== group.latestGeneration) {
      throw new Error("decisions are locked once a newer generation exists");
    }
    const gen = generationRecord(project.id, group.id, mockup.generation);
    const siblings = mockupsOfGeneration(project.id, group.id, mockup.generation);
    for (const other of siblings) {
      other.winner = other.id === mockup.id;
      other.hidden = other.id !== mockup.id;
      other.updatedAt = nowIso();
    }
    if (gen) gen.hiddenMockupIds = siblings.filter((x) => x.id !== mockup.id).map((x) => x.id);
    group.baseMockupId = mockup.id;
    group.implementationMockupId = mockup.id;
    group.queuedAt = nowIso();
    group.hibernated = true;
    group.seenGeneration = group.latestGeneration || 0;
    state.closedTabs[project.id] = projectGroups(project)
      .filter((g) => g.hibernated)
      .map((g) => g.id);
    return {
      id: mockup.id,
      variant: mockup.variant,
      file: path.join(projectRoot(project), mockup.file),
      verdict: verdictFor(mockup.id),
    };
  }

  function queueForImplementation(projectId, groupId, mockupId) {
    const project = requireProject(projectId);
    const group = requireGroup(project, groupId);
    const mockup = mockupId ? state.mockups[String(mockupId)] : implicitBaseOf(group);
    if (!mockup) throw new Error("choose a mockup to queue for implementation");
    const entry = applyQueueToGroup(project, group, mockup);
    writeProjectMd(project);
    recordEvent("queue", { projectId, groupId, mockupId: entry.id, variant: entry.variant });
    saveState();
    return snapshot();
  }

  function unqueueForImplementation(projectId, groupId) {
    const project = requireProject(projectId);
    const group = requireGroup(project, groupId);
    if (!group.implementationMockupId) throw new Error("group is not queued for implementation");
    group.implementationMockupId = null;
    group.queuedAt = null;
    group.hibernated = false;
    group.seenGeneration = group.latestGeneration || 0;
    state.closedTabs[projectId] = projectGroups(project)
      .filter((g) => g.hibernated)
      .map((g) => g.id);
    writeProjectMd(project);
    recordEvent("unqueue", { projectId, groupId });
    saveState();
    return snapshot();
  }

  /* ------------------------------------------------------- implementation */

  function buildImplementationJson(project, iteration) {
    const queue = implementationQueue(project);
    return {
      schema: "mockup-hub/iteration@2",
      iteration,
      kind: "implementation",
      project: {
        id: project.id,
        name: project.name,
        root: projectRoot(project),
        initialPrompt: project.initialPrompt || "",
        app: project.app?.path ? { path: project.app.path } : null,
      },
      files: {
        project: projectJsonPath(project),
        md: projectMdPath(project),
        iteration: path.join(iterationDir(project), pad3(iteration) + ".json"),
        agents: agentsPath(),
        skill: skillPath(),
        assets: assetsDir(project),
      },
      rules: rulesFor(project),
      summary: {
        withData: [],
        withoutData: [],
        queued: queue.map((item, i) => ({
          index: i + 1,
          id: item.groupId,
          name: item.groupName,
          mockupId: item.mockupId,
          variant: item.variant,
        })),
      },
      implementation: queue.map((item) => {
        const group = state.groups[groupKey(project.id, item.groupId)];
        const baseline = group ? baselineRef(project, group) : null;
        return {
          groupId: item.groupId,
          groupName: item.groupName,
          mockupId: item.mockupId,
          variant: item.variant,
          title: item.title,
          file: item.fileAbs,
          url: item.url,
          verdict: item.verdict,
          messages: item.messages,
          keeps: item.keeps,
          notes: item.notes,
          rules: rulesFor(project, item.groupId),
          fidelity: fidelityObj(group?.fidelity || "free"),
          ...(baseline ? { baseline } : {}),
          queuedAt: item.queuedAt,
        };
      }),
      groups: [],
      registration: {},
      createdAt: nowIso(),
    };
  }

  const comparable = (json) => {
    if (!json) return "";
    const { createdAt, iteration, files, ...rest } = json;
    return JSON.stringify(rest);
  };

  function writeImplementationIteration(project) {
    const queue = implementationQueue(project);
    if (!queue.length) throw new Error("no groups are queued for implementation");
    // An identical implementation handoff is reused rather than written twice.
    const latest = latestIterationFile(project);
    const previous = latest ? readJsonFile(latest.file) : null;
    let iteration = nextIterationNumber(project);
    let json = buildImplementationJson(project, iteration);
    let file;
    let reused = false;
    if (previous?.kind === "implementation" && comparable(previous) === comparable(json)) {
      iteration = latest.number;
      json = previous;
      file = latest.file;
      reused = true;
    } else {
      file = writeIterationFile(project, json);
    }
    state.iterations[project.id] = {
      latest: iteration,
      latestFile: path.relative(projectRoot(project), file).split(path.sep).join("/"),
      activePrompt: buildPrompt(json),
      kind: "implementation",
      summary: json.summary,
      updatedAt: json.createdAt,
    };
    setProjectStatus(project.id, "done", { auto: true });
    writeProjectMd(project);
    recordEvent("implementation", { projectId: project.id, iteration, queued: queue.length, reused });
    saveState();
    return {
      ...snapshot(),
      iteration,
      kind: "implementation",
      reused,
      file: path.relative(rootDir, file).split(path.sep).join("/"),
      json,
    };
  }

  function saveImplementation(projectId) {
    const project = requireProject(projectId);
    return writeImplementationIteration(project);
  }

  function ensureGroupInProject(project, name, mode) {
    const id = slugify(name, "group");
    let group = state.groups[groupKey(project.id, id)];
    if (group) return group;
    if (mode !== "fresh" && mode !== "initial") {
      throw new Error(`group not found: ${name} (project-fresh additions may auto-create groups)`);
    }
    group = ensureGroup(project.id, { id, name: String(name), order: projectGroups(project).length });
    project.groups = [...(project.groups || []), id];
    writeProjectJson(project);
    return group;
  }

  function isHibernated(project, group) {
    return Boolean(state.groups[groupKey(project.id, group.id)]?.hibernated);
  }

  /* ------------------------------------------------------------ iterations */

  // Fields every generating group carries, whatever its mode.
  function planExtras(project, group, info, choice, mode) {
    if (choice?.requestBaseline && !project.app?.path) {
      throw new Error(`set the project's app path before requesting a baseline for "${group.name}"`);
    }
    return {
      variantCount: cleanVariantCount(choice?.variantCount, mode === "revise" ? 1 : DEFAULT_VARIANTS),
      changeBudget: budgetObj(cleanChangeBudget(choice?.changeBudget)),
      fidelity: fidelityObj(cleanFidelity(group.fidelity)),
      rules: rulesFor(project, group.id),
      assetsRelative: assetsRel(project, info.targetDir),
      baseline: choice?.requestBaseline ? baselineRequired(project, group.id) : baselineRef(project, group),
      references: referencesFor(project, group, choice?.referenceGroupIds),
    };
  }

  function generationEntryFor(project, group, info, choice) {
    const mode = String(choice.mode);
    const note = String(choice.note || "").trim();
    const common = {
      id: group.id,
      name: group.name,
      mode,
      hasData: true,
      targetGeneration: info.targetGeneration,
      currentGeneration: info.latest,
      targetDir: info.targetDir,
      notes: note ? [note] : [],
      currentMockups: info.currentMockups,
      ...planExtras(project, group, info, choice, mode),
    };
    common.ideas = cleanIdeas(choice.ideas, common.variantCount);
    if (!common.ideas && common.variantCount > 1 && mode !== "revise") common.variety = VARIETY;
    if (mode === "evolve" || mode === "revise") {
      const base = implicitBaseOf(group);
      if (!base) throw new Error(`"${group.name}" has no picked winner to ${mode === "revise" ? "fix" : "evolve"} from`);
      if (mode === "revise" && !note) throw new Error(`"${group.name}": say what the quick fix should change`);
      const entry = { ...common, base: mockupRef(project, base, { keeps: keepsFor(base.id) }) };
      if (mode === "revise") entry.suggestedVariant = nextRevisionVariant(base.variant);
      return entry;
    }
    if (mode === "ratings") {
      // A picked winner counts as judged even without a verdict.
      const rated = latestGenerationMockups(group).filter((m) => verdictFor(m.id) != null || m.winner);
      if (!rated.length) throw new Error(`"${group.name}" has no verdicts for ratings mode`);
      return { ...common, ratings: rated.map((m) => mockupRef(project, m, { keeps: keepsFor(m.id), ...(m.winner ? { winner: true } : {}) })) };
    }
    if (mode === "combine") {
      let keeps = keepsOfGroup(project, group);
      if (Array.isArray(choice.keepIds)) {
        const wanted = new Set(choice.keepIds.map(String));
        keeps = keeps.filter((k) => wanted.has(k.keepId));
      }
      if (!keeps.length) throw new Error(`"${group.name}" has no keep-tags to combine`);
      const base = implicitBaseOf(group);
      return { ...common, keeps, ...(base ? { base: mockupRef(project, base) } : {}) };
    }
    if (mode === "sources") {
      const ids = Array.isArray(choice.sourceIds) && choice.sourceIds.length ? choice.sourceIds : group.seedSourceIds || [];
      const sources = ids.map((id) => {
        const m = state.mockups[String(id)];
        if (!m || m.projectId !== project.id) throw new Error(`source mockup not found: ${id}`);
        const owner = state.groups[groupKey(project.id, m.groupId)];
        return mockupRef(project, m, { groupName: owner?.name || m.groupId, keeps: keepsFor(m.id) });
      });
      if (!sources.length) throw new Error(`"${group.name}" has no source mockups selected`);
      return { ...common, sources };
    }
    return { ...common, mode: "fresh" };
  }

  // Write the iteration, reusing the latest number while nothing has been
  // registered against it (an unconsumed plan is still a draft).
  function commitIteration(project, buildJson) {
    const latest = latestIterationFile(project);
    let number = nextIterationNumber(project);
    let previous = null;
    if (latest) {
      const prevJson = readJsonFile(latest.file);
      if (
        prevJson &&
        (prevJson.kind === "iterate" || prevJson.kind === "project-fresh") &&
        !iterationConsumed(project, latest.number)
      ) {
        number = latest.number;
        previous = prevJson;
      }
    }
    let json = buildJson(number);
    json.createdAt = nowIso();
    let file;
    let reused = false;
    if (previous && comparable(previous) === comparable(json)) {
      json = previous;
      file = latest.file;
      reused = true;
    } else {
      file = writeIterationFile(project, json);
    }
    return { json, file, iteration: number, overwrote: Boolean(previous) && !reused, reused };
  }

  function finishIteration(project, kind, commit, extraEvent = {}) {
    setIterationState(project, commit.json, commit.file);
    if (project.status !== "active") setProjectStatus(project.id, "active", { auto: true });
    writeProjectMd(project);
    recordEvent("iteration", {
      projectId: project.id,
      iteration: commit.iteration,
      kind,
      overwrote: commit.overwrote,
      reused: commit.reused,
      groups: (commit.json.groups || [])
        .filter((g) => g.hasData)
        .map((g) => ({ id: g.id, mode: g.mode, variantCount: g.variantCount ?? null })),
      ...extraEvent,
    });
    saveState();
    return {
      ...snapshot(),
      iteration: commit.iteration,
      kind,
      overwrote: commit.overwrote,
      reused: commit.reused,
      file: path.relative(rootDir, commit.file).split(path.sep).join("/"),
      json: commit.json,
    };
  }

  function saveIteration(projectId, payload = {}) {
    const project = requireProject(projectId);
    const kind = payload.kind === "project-fresh" ? "project-fresh" : "iterate";
    const allGroups = projectGroups(project).filter((g) => !isHibernated(project, g));
    if (!allGroups.length) throw new Error("project has no active groups");
    const selected = Array.isArray(payload.groups) ? payload.groups : [];
    const selectedById = new Map(selected.map((g) => [String(g.id), g]));

    if (kind === "iterate" && !selected.some((g) => String(g.mode || "") !== "skip")) {
      throw new Error("select at least one group to iterate or queue for implementation");
    }

    const groupState = new Map();
    for (const group of allGroups) {
      groupState.set(group.id, {
        latest: latestGenIndex(group),
        targetGeneration: latestGenIndex(group) + 1,
        targetDir: path.join(projectRoot(project), "groups", group.id, `gen-${pad3(latestGenIndex(group) + 1)}`),
        currentMockups: latestGenerationMockups(group).map((m) => ({
          id: m.id,
          variant: m.variant,
          verdict: verdictFor(m.id),
          hidden: Boolean(m.hidden),
        })),
      });
    }

    if (kind === "project-fresh") {
      const entries = allGroups.map((group) => {
        const info = groupState.get(group.id);
        const choice = { ...(selectedById.get(group.id) || {}), variantCount: payload.variantCount, changeBudget: payload.changeBudget };
        return {
          id: group.id,
          name: group.name,
          mode: "fresh",
          hasData: true,
          targetGeneration: info.targetGeneration,
          currentGeneration: info.latest,
          targetDir: info.targetDir,
          currentMockups: info.currentMockups,
          notes: [],
          ...planExtras(project, group, info, choice, "fresh"),
        };
      });
      const commit = commitIteration(project, (iteration) =>
        buildIterationJson({ project, kind, iteration, entries, projectNote: String(payload.projectNote || "") })
      );
      for (const group of allGroups) {
        group.baseMockupId = null;
        group.ratingContextIds = [];
      }
      return finishIteration(project, kind, commit, { queued: 0 });
    }

    // Queue decisions are applied before generation entries are built. Queued
    // groups close (hibernate) and are deliberately excluded from generation.
    const queueEntries = [];
    const queuePlans = [];
    const queuedGroupIds = new Set();
    for (const group of allGroups) {
      const choice = selectedById.get(group.id);
      if (!choice || String(choice.mode || "") !== "queue") continue;
      const info = groupState.get(group.id);
      const mockupId = choice.mockupId ? String(choice.mockupId) : implicitBaseOf(group)?.id || null;
      if (!mockupId) throw new Error(`choose a mockup to queue for "${group.name}"`);
      const mockup = state.mockups[mockupId];
      if (!mockup || mockup.projectId !== project.id || mockup.groupId !== group.id) {
        throw new Error(`mockup not found in group "${group.name}"`);
      }
      if (mockup.generation !== group.latestGeneration) {
        throw new Error(`"${group.name}" can only queue a mockup from its latest generation`);
      }
      queuedGroupIds.add(group.id);
      queuePlans.push({ group, mockup });
      queueEntries.push({
        id: group.id,
        name: group.name,
        mode: "queue",
        hasData: false,
        targetGeneration: info.latest,
        currentGeneration: info.latest,
        targetDir: path.join(projectRoot(project), "groups", group.id, `gen-${pad3(info.latest || 1)}`),
        currentMockups: info.currentMockups,
        queued: {
          id: mockup.id,
          variant: mockup.variant,
          file: path.join(projectRoot(project), mockup.file),
          verdict: verdictFor(mockup.id),
        },
      });
    }

    const remainingGroups = allGroups.filter((group) => !queuedGroupIds.has(group.id));
    const generationEntries = [];
    for (const group of remainingGroups) {
      const info = groupState.get(group.id);
      const choice = selectedById.get(group.id);
      const mode = choice && String(choice.mode || "") !== "skip" ? String(choice.mode) : "skip";
      if (mode === "skip" || !PLAN_MODES.has(mode)) {
        generationEntries.push({
          id: group.id,
          name: group.name,
          mode: "skip",
          hasData: false,
          targetGeneration: info.targetGeneration,
          currentGeneration: info.latest,
          targetDir: info.targetDir,
          currentMockups: info.currentMockups,
        });
        continue;
      }
      generationEntries.push(generationEntryFor(project, group, info, choice));
    }

    const hasGenerationData = generationEntries.some((entry) => entry.hasData);
    for (const plan of queuePlans) applyQueueToGroup(project, plan.group, plan.mockup);
    if (!hasGenerationData) {
      if (!queueEntries.length) {
        throw new Error("select at least one group to iterate or queue for implementation");
      }
      const activeLeft = projectGroups(project).filter((g) => !g.hibernated);
      if (!activeLeft.length) {
        if (implementationQueue(project).length) {
          return writeImplementationIteration(project);
        }
        throw new Error("select at least one group to iterate or queue for implementation");
      }
      writeProjectMd(project);
      recordEvent("queue", { projectId, groups: queueEntries.map((entry) => entry.id) });
      saveState();
      return {
        ...snapshot(),
        iteration: null,
        kind: "queued",
        queuedOnly: true,
        queued: queueEntries.map((entry) => ({
          id: entry.id,
          name: entry.name,
          mockupId: entry.queued?.id || null,
          variant: entry.queued?.variant || null,
        })),
      };
    }

    const entryByGroup = new Map();
    for (const entry of queueEntries) entryByGroup.set(entry.id, entry);
    for (const entry of generationEntries) entryByGroup.set(entry.id, entry);
    const entries = allGroups.map((group) => entryByGroup.get(group.id)).filter(Boolean);

    const commit = commitIteration(project, (iteration) =>
      buildIterationJson({ project, kind, iteration, entries, projectNote: "" })
    );

    // Record planned context for groups that will generate; queued groups keep
    // the queued mockup as their base.
    for (const group of remainingGroups) {
      const entry = entries.find((e) => e.id === group.id);
      if (!entry) continue;
      if (entry.base) {
        group.baseMockupId = entry.base.id;
        group.ratingContextIds = [];
      } else if (entry.mode === "ratings") {
        group.baseMockupId = null;
        group.ratingContextIds = (entry.ratings || []).map((r) => r.id);
      } else {
        group.baseMockupId = null;
        group.ratingContextIds = [];
      }
    }

    return finishIteration(project, kind, commit, { queued: queueEntries.length });
  }

  function iterationPrompt(projectId) {
    const project = requireProject(projectId);
    reconcileIterations(project);
    const view = promptView(project);
    if (!view) return null;
    return view;
  }

  function resolveProjectFile(slug, rel) {
    const project = Object.values(state.projects).find((p) => p.slug === slug || p.id === slug);
    const folder = project ? project.slug || project.id : slug;
    const base = path.resolve(path.join(projectsDir, folder));
    const abs = path.resolve(base, String(rel || ""));
    if (abs !== base && !abs.startsWith(base + path.sep)) return null;
    if (!isFile(abs)) return null;
    return abs;
  }

  /* -------------------------------------------------------------- migration */

  function ensureParent(p) {
    fs.mkdirSync(path.dirname(p), { recursive: true });
  }

  function legacyAppRoot(app) {
    return path.resolve(rootDir, String(app.root || ""));
  }

  function legacyMockupsRoot(app) {
    return path.join(legacyAppRoot(app), app.mockupsDir || "mockups");
  }

  function importLegacyApp(app, legacyState, next, oldToNew) {
    const projectId = slugify(app.id || app.name || "project");
    if (next.projects[projectId]) return null;
    const projectName = String(app.name || projectId);
    const project = {
      id: projectId,
      name: projectName,
      slug: projectId,
      root: `projects/${projectId}`,
      initialPrompt: `Imported from ${projectName}`,
      groups: [],
      createdAt: nowIso(),
    };
    const projectAbs = path.join(projectsDir, projectId);
    fs.mkdirSync(projectAbs, { recursive: true });

    const pages = Array.isArray(app.pages) && app.pages.length
      ? app.pages
      : Object.values(legacyState.pages || {})
          .filter((p) => p.appId === app.id)
          .map((p) => ({ id: p.id, name: p.name }));
    let groupList = normalizeGroupList(pages.map((p) => ({ id: p.id, name: p.name || p.id })));
    if (!groupList.length) groupList = normalizeGroupList([{ id: "main", name: "Main" }]);

    const mdir = legacyMockupsRoot(app);
    let importedMockups = 0;
    let importedReviews = 0;

    for (const group of groupList) {
      const page = pages.find((p) => slugify(p.id || p.name) === group.id) || {};
      const legacyPageKey = `${app.id}/${page.id || group.id}`;
      const legacyMockups = Object.values(legacyState.mockups || {})
        .filter((m) => m.appId === app.id && (m.pageKey === legacyPageKey || m.pageId === (page.id || group.id)))
        .sort((a, b) => Number(a.round) - Number(b.round) || String(a.variant).localeCompare(String(b.variant)));

      const rounds = [...new Set(legacyMockups.map((m) => Number(m.round) || 0))].sort((a, b) => a - b);
      if (!rounds.length) {
        groupList = groupList.map((g) => (g.id === group.id ? g : g));
        continue;
      }

      let previousWinnerId = null;
      for (let r = 0; r < rounds.length; r++) {
        const round = rounds[r];
        const generation = r + 1;
        const genDirRel = `groups/${group.id}/gen-${pad3(generation)}`;
        const genDirAbs = path.join(projectAbs, genDirRel);
        fs.mkdirSync(genDirAbs, { recursive: true });

        // Preserve relative asset references by mirroring the legacy tree shape.
        copyAssetTree(mdir, path.join(projectAbs, "groups"), { skipHtml: true });
        copyAssetTree(path.join(mdir, page.id || group.id), path.join(projectAbs, "groups", group.id), { skipHtml: true });
        copyAssetTree(
          path.join(mdir, page.id || group.id, `round-${round}`),
          genDirAbs,
          { skipHtml: true }
        );

        const roundMockups = legacyMockups.filter((m) => (Number(m.round) || 0) === round);
        const ids = [];
        for (const legacy of roundMockups) {
          const src = path.join(mdir, legacy.file);
          if (!isFile(src)) continue;
          const ext = path.extname(legacy.file) || ".html";
          const variant = String(legacy.variant || path.basename(legacy.file, ext));
          const destRel = `${genDirRel}/${variant}${ext}`;
          const destAbs = path.join(projectAbs, destRel);
          ensureParent(destAbs);
          fs.copyFileSync(src, destAbs);

          const newId = mockupId(projectId, group.id, generation, variant);
          const mode = round === 0 ? "initial" : previousWinnerId ? "evolve" : "fresh";
          const sidecar = {
            schema: "mockup-hub/mockup@1",
            project: projectId,
            group: group.id,
            iteration: Math.max(0, generation - 1),
            generation,
            variant,
            mode,
            parentMockupId: previousWinnerId,
            sourceMockupIds: [],
            title: String(legacy.title || `${group.name} ${variant}`),
            agent: String(legacy.agent || "imported"),
            notes: String(legacy.notes || ""),
            createdAt: legacy.createdAt || nowIso(),
          };
          writeJsonAtomic(destAbs.replace(/\.html?$/i, "") + ".json", sidecar);

          next.mockups[newId] = {
            id: newId,
            projectId,
            groupId: group.id,
            groupKey: groupKey(projectId, group.id),
            generation,
            iteration: Math.max(0, generation - 1),
            variant,
            title: String(legacy.title || `${group.name} ${variant}`),
            file: destRel,
            agent: String(legacy.agent || "imported"),
            notes: String(legacy.notes || ""),
            parentId: previousWinnerId,
            sourceMockupIds: [],
            hidden: false,
            winner: false,
            createdAt: legacy.createdAt || nowIso(),
            updatedAt: nowIso(),
            mtime: 0,
          };
          oldToNew.set(legacy.id, newId);
          ids.push({ newId, legacy });
          importedMockups++;
        }

        if (!ids.length) continue;

        // Legacy base/winner status decides the generation winner.
        const winnerEntry =
          ids.find(({ legacy }) => legacy.status === "winner" || legacy.status === "base") || null;
        const winnerId = winnerEntry ? winnerEntry.newId : null;
        for (const { newId } of ids) {
          next.mockups[newId].winner = newId === winnerId;
          next.mockups[newId].hidden = Boolean(winnerId) && newId !== winnerId;
        }
        const gkey = generationKey(projectId, group.id, generation);
        next.generations[gkey] = {
          key: gkey,
          projectId,
          groupId: group.id,
          index: generation,
          iteration: Math.max(0, generation - 1),
          mode: round === 0 ? "initial" : previousWinnerId ? "evolve" : "fresh",
          baseMockupId: previousWinnerId,
          sourceMockupIds: [],
          hiddenMockupIds: winnerId ? ids.filter(({ newId }) => newId !== winnerId).map(({ newId }) => newId) : [],
          createdAt: ids[0]?.legacy.createdAt || nowIso(),
        };
        if (winnerId) previousWinnerId = winnerId;
      }
    }

    // Map old reviews.
    const legacyReviews = Array.isArray(legacyState.reviews) ? legacyState.reviews : [];
    for (const legacyReview of legacyReviews) {
      if (legacyReview.targetType === "mockup") {
        // Only map reviews for this app's mockups; oldToNew is shared.
        const legacyMockup = legacyState.mockups?.[legacyReview.targetId];
        if (!legacyMockup || legacyMockup.appId !== app.id) continue;
        const newId = oldToNew.get(legacyReview.targetId);
        if (!newId) continue;
        const review = next.reviews[newId] || (next.reviews[newId] = freshReview());
        if (Number.isInteger(Number(legacyReview.stars)) && Number(legacyReview.stars) > 0) {
          review.legacyStars = Number(legacyReview.stars);
          review.verdict = starsToVerdict(legacyReview.stars);
        }
        if (legacyReview.note) {
          const msgId = "msg_import_" + sha(newId + legacyReview.createdAt + legacyReview.note);
          if (!review.messages.some((m) => m.id === msgId)) {
            review.messages.push({
              id: msgId,
              text: String(legacyReview.note),
              createdAt: legacyReview.createdAt || nowIso(),
            });
          }
        }
        review.updatedAt = legacyReview.createdAt || nowIso();
        importedReviews++;
      } else if (legacyReview.targetType === "page") {
        const [targetAppId, pageId] = String(legacyReview.targetId || "").split("/");
        if (targetAppId !== app.id || !pageId) continue;
        const groupId = slugify(pageId);
        const candidates = Object.values(next.mockups)
          .filter((m) => m.projectId === projectId && m.groupId === groupId)
          .sort((a, b) => b.generation - a.generation || String(a.variant).localeCompare(String(b.variant)));
        const target = candidates.find((m) => m.winner) || candidates[0];
        if (!target) continue;
        const review = next.reviews[target.id] || (next.reviews[target.id] = freshReview());
        const stars = Number(legacyReview.stars) || 0;
        const note = legacyReview.note ? ` — ${legacyReview.note}` : "";
        const msgId = "msg_import_page_" + sha(target.id + legacyReview.createdAt);
        if (!review.messages.some((m) => m.id === msgId)) {
          review.messages.push({
            id: msgId,
            text: `[imported page review] ${stars ? stars + "★" : "no stars"}${note}`,
            createdAt: legacyReview.createdAt || nowIso(),
          });
        }
        importedReviews++;
      }
    }

    // Finalize group pointers.
    for (const group of groupList) {
      const gens = Object.values(next.generations)
        .filter((g) => g.projectId === projectId && g.groupId === group.id)
        .sort((a, b) => a.index - b.index);
      const latest = gens[gens.length - 1];
      const key = groupKey(projectId, group.id);
      const latestMockups = latest
        ? Object.values(next.mockups).filter(
            (m) => m.projectId === projectId && m.groupId === group.id && m.generation === latest.index
          )
        : [];
      const winner = latestMockups.find((m) => m.winner) || null;
      next.groups[key] = {
        key,
        projectId,
        id: group.id,
        name: group.name,
        order: group.order,
        nextGeneration: latest ? latest.index + 1 : 1,
        latestGeneration: latest ? latest.index : 0,
        baseMockupId: winner ? winner.id : null,
        ratingContextIds: [],
        hibernated: false,
        seenGeneration: latest ? latest.index : 0,
        createdAt: group.createdAt || nowIso(),
      };
    }

    project.groups = groupList.map((g) => g.id);
    next.projects[projectId] = project;
    next.closedTabs[projectId] = [];
    writeJsonAtomic(path.join(projectAbs, "project.json"), projectJsonFor(project, groupList));

    // Initial iteration record.
    const entries = groupList.map((g) => {
      const latest = next.groups[groupKey(projectId, g.id)]?.latestGeneration || 0;
      const targetGeneration = latest + 1;
      return {
        id: g.id,
        name: g.name,
        mode: latest > 0 ? "fresh" : "initial",
        hasData: true,
        targetGeneration,
        currentGeneration: latest,
        targetDir: path.join(projectAbs, "groups", g.id, `gen-${pad3(targetGeneration)}`),
        currentMockups: [],
        notes: [],
      };
    });
    state = next; // buildIterationJson reads project paths only
    const json = buildIterationJson({ project, kind: "initial", iteration: 0, entries });
    json.project.initialPrompt = project.initialPrompt;
    json.createdAt = nowIso();
    const iterFile = writeIterationFile(project, json);
    next.iterations[projectId] = {
      latest: 0,
      latestFile: path.relative(projectAbs, iterFile).split(path.sep).join("/"),
      activePrompt: buildPrompt(json),
      kind: "initial",
      summary: json.summary,
      updatedAt: json.createdAt,
    };
    return { projectId, importedMockups, importedReviews };
  }

  function migrateLegacy(legacyState, legacyConfig) {
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(migratingPath, nowIso());
    try {
      try {
        fs.rmSync(projectsDir, { recursive: true, force: true });
      } catch {}
      fs.mkdirSync(projectsDir, { recursive: true });

      if (!isFile(legacyStatePath)) writeJsonAtomic(legacyStatePath, legacyState);
      if (legacyConfig && legacyConfig.apps && !isFile(legacyConfigPath)) {
        writeJsonAtomic(legacyConfigPath, legacyConfig);
      }

      const next = freshState();
      next.migratedFromLegacy = true;
      next.createdAt = nowIso();
      const oldToNew = new Map();
      const apps = Array.isArray(legacyConfig?.apps) ? legacyConfig.apps : [];
      const report = { projects: 0, mockups: 0, reviews: 0 };

      for (const app of apps) {
        const result = importLegacyApp(app, legacyState, next, oldToNew);
        if (result) {
          report.projects++;
          report.mockups += result.importedMockups;
          report.reviews += result.importedReviews || 0;
        }
      }
      // If there were no configured apps but legacy pages exist, import a catch-all.
      if (!apps.length && legacyState.pages && Object.keys(legacyState.pages).length) {
        const fallback = { id: "imported", name: "Imported", pages: [] };
        const result = importLegacyApp(fallback, legacyState, next, oldToNew);
        if (result) {
          report.projects++;
          report.mockups += result.importedMockups;
          report.reviews += result.importedReviews || 0;
        }
      }

      state = next;
      saveState();
      for (const project of Object.values(state.projects)) writeProjectMd(project);
      reduceConfigFile();
      migrationReport = report;
      recordEvent("migrate", report);
      try {
        fs.rmSync(migratingPath, { force: true });
      } catch {}
    } catch (err) {
      // Leave the legacy backup intact; remove only the partial new tree so the
      // next start can retry from a clean slate.
      try {
        fs.rmSync(projectsDir, { recursive: true, force: true });
      } catch {}
      try {
        fs.mkdirSync(projectsDir, { recursive: true });
      } catch {}
      try {
        fs.rmSync(migratingPath, { force: true });
      } catch {}
      state = freshState();
      migrationReport = { projects: 0, mockups: 0, error: err.message };
      recordEvent("migrate.error", { error: err.message });
      return;
    }
  }

  function migrate(force = false) {
    if (!force && (state.migratedFromLegacy || Object.keys(state.projects || {}).length > 0)) {
      return { ...(migrationReport || { projects: 0, mockups: 0 }), already: true };
    }
    const legacyState = readJsonFile(legacyStatePath) || (isLegacyState(readJsonFile(statePath)) ? readJsonFile(statePath) : null);
    const legacyConfig = readJsonFile(legacyConfigPath) || readConfigRaw();
    if (!legacyState) return { projects: 0, mockups: 0, message: "no legacy state to migrate" };
    migrateLegacy(legacyState, legacyConfig);
    scan(true);
    return { ...(migrationReport || { projects: 0, mockups: 0 }), already: false };
  }

  /* -------------------------------------------------------------------- init */

  function init() {
    fs.mkdirSync(dataDir, { recursive: true });
    fs.mkdirSync(projectsDir, { recursive: true });
    const rawCfg = loadConfig();
    const rawState = readJsonFile(statePath);
    const staleMigration = isFile(migratingPath);
    if (staleMigration && !isV2State(rawState)) {
      try {
        fs.rmSync(projectsDir, { recursive: true, force: true });
      } catch {}
      fs.mkdirSync(projectsDir, { recursive: true });
    }

    // normalizeState mutates in place; compare against the raw text so a
    // one-time migration (e.g. stars → verdicts) is written straight away.
    const rawText = isV2State(rawState) ? JSON.stringify(rawState) : null;
    state = isV2State(rawState) ? normalizeState(rawState) : freshState();
    if (rawText !== null && JSON.stringify(state) !== rawText) saveState();

    const legacyBackup = isFile(legacyStatePath) ? readJsonFile(legacyStatePath) : null;
    const legacySource = isLegacyState(rawState)
      ? rawState
      : isLegacyState(legacyBackup)
        ? legacyBackup
        : null;
    const hasImported = listProjectDirs().length > 0 || Object.keys(state.projects || {}).length > 0;
    if (legacySource && !hasImported) {
      migrateLegacy(legacySource, rawCfg.apps ? rawCfg : readJsonFile(legacyConfigPath));
    }

    config = { title: rawCfg.title || config.title, port: Number(rawCfg.port) || config.port };
    scan(true);
  }

  init();

  return {
    root: rootDir,
    config: getConfig,
    port: getPort,
    snapshot,
    scan,
    createProject,
    renameProject,
    addGroup,
    hibernateGroup,
    restoreGroup,
    updateProject,
    setProjectStatus,
    setProjectApp,
    addRule,
    removeRule,
    setGroupFidelity,
    setGroupReference,
    setVerdict,
    setRating,
    addFeedback,
    addKeep,
    removeKeep,
    pickWinner,
    unpickWinner,
    queueForImplementation,
    unqueueForImplementation,
    saveImplementation,
    saveIteration,
    iterationPrompt,
    resolveProjectFile,
    migrate,
    projectView: (projectId) => {
      const project = findProjectAny(projectId);
      return project ? projectView(project) : null;
    },
    lastMigration: () => migrationReport,
  };
}
