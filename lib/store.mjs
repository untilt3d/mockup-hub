import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";

const nowIso = () => new Date().toISOString();
const sha = (s) => crypto.createHash("sha1").update(s).digest("hex").slice(0, 10);
const pad3 = (n) => String(n).padStart(3, "0");

const MODES = new Set(["initial", "evolve", "ratings", "fresh"]);
const ITERATION_KINDS = new Set(["initial", "iterate", "project-fresh"]);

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
      review.messages = Array.isArray(review.messages) ? review.messages : [];
      if (!("stars" in review)) review.stars = null;
    }
  } else {
    state.reviews = {};
  }
  return state;
}

function starString(stars) {
  if (!stars) return "unrated";
  return "★".repeat(stars) + "☆".repeat(Math.max(0, 5 - stars));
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
    out.push({ id, name, order: out.length, createdAt: nowIso() });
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
        createdAt: group.createdAt || nowIso(),
      };
    } else {
      if (group.name) g.name = String(group.name);
      if (group.order != null) g.order = num(group.order) ?? g.order;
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

  function buildIterationJson({ project, kind, iteration, entries, projectNote = "" }) {
    const rootAbs = projectRoot(project);
    const json = {
      schema: "mockup-hub/iteration@1",
      iteration,
      kind,
      project: {
        id: project.id,
        name: project.name,
        root: rootAbs,
        initialPrompt: project.initialPrompt || "",
      },
      files: {
        project: projectJsonPath(project),
        md: projectMdPath(project),
        iteration: path.join(iterationDir(project), pad3(iteration) + ".json"),
        agents: agentsPath(),
        skill: skillPath(),
      },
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
      const base = entry.base || null;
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
      if (base) g.base = base;
      if (entry.ratings) g.ratings = entry.ratings;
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
      sourceMockupIds: (regGroup?.ratings || []).map((r) => r.id),
      notes: "<why this variant exists>",
    };
    const command =
      `node "${cliPath()}" add --project ${project.id} --group <group> --iteration ${iteration} ` +
      `--variant <VARIANT> --file "${path.join(firstTarget, "<VARIANT>.html")}" --agent "claude-code/<model>"`;
    json.registration = { command, sidecar };
    return json;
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
      lines.push("Queued for implementation:");
      const queue = Array.isArray(json.implementation) ? json.implementation : [];
      if (queue.length) {
        for (const q of queue) {
          const stars = q.stars ? `${q.stars}★` : "unrated";
          lines.push(`${q.groupName} — ${q.variant} (${stars}) — ${q.file}`);
        }
      } else {
        lines.push("- none");
      }
      lines.push("");
      lines.push("Then run:");
      lines.push(`node "${cliPath()}" scan`);
      return lines.join("\n");
    }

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
        lines.push(`${g.index}. ${g.name} — write to ${g.targetDir}`);
      }
    } else {
      const withData = json.groups.filter((g) => g.hasData);
      const queued = json.groups.filter((g) => g.mode === "queue");
      const withoutData = json.groups.filter((g) => !g.hasData && g.mode !== "queue");
      if (json.kind === "initial") {
        lines.push("Generate a new generation for every group below, following each group's mode.");
        lines.push("");
        lines.push("Groups to mock up:");
        for (const g of withData) lines.push(`${g.index}. ${g.name} — mode ${g.mode} — write to ${g.targetDir}`);
      } else {
        lines.push("Groups with iteration data (iterate these):");
        if (withData.length) {
          for (const g of withData) lines.push(`${g.index}. ${g.name} — mode ${g.mode}`);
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
          "All group notes, ratings, base files, source mockups, target folders, and the exact registration command are in the JSON."
        );
        lines.push(
          "Follow the mode for each group with data. Do not generate for groups queued for implementation or listed with no data. Do not change human ratings, notes, or queued selections."
        );
      }
    }

    lines.push("");
    lines.push(`Registration command (replace <group>, <VARIANT>, and paths):`);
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

  function starsFor(mockupIdValue) {
    const review = reviewsFor(mockupIdValue);
    return review && Number.isInteger(review.stars) ? review.stars : null;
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
          stars: starsFor(mockup.id),
          messages: (reviewsFor(mockup.id)?.messages || []).slice(),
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
          `- ${item.groupName} — ${item.variant} (${starString(item.stars)}) — ${item.file}${item.queuedAt ? ` — queued ${item.queuedAt}` : ""}`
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
          `- Queued for implementation: ${queuedMockup.variant} (${starString(starsFor(queuedMockup.id))})`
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
        const rated = mockups.filter((m) => starsFor(m.id) != null);
        const decision = winner
          ? `winner ${winner.variant} (${starString(starsFor(winner.id))})`
          : gen.mode === "fresh"
            ? "fresh"
            : rated.length
              ? "ratings"
              : "none yet";
        lines.push(`### Generation ${gen.index} — ${gen.mode}`);
        lines.push(`- Decision: ${decision}`);
        lines.push(`- Mode: ${gen.mode}`);
        lines.push("");
        const shown = winner ? [winner] : mockups;
        for (const m of shown) {
          const stars = starsFor(m.id);
          lines.push(`#### ${m.variant} — ${starString(stars)}${stars ? ` (${stars}/5)` : ""}`);
          lines.push(`- Agent notes: ${m.notes || "—"}`);
          const review = reviewsFor(m.id);
          if (review?.messages?.length) {
            lines.push("- Feedback:");
            for (const msg of review.messages) {
              lines.push(`  - ${msg.createdAt}: ${msg.text}`);
            }
          }
          lines.push("");
        }
        const hidden = mockups.filter((m) => m.hidden && (!winner || m.id !== winner.id));
        if (hidden.length) {
          lines.push(
            `- Hidden siblings: ${hidden.map((m) => `${m.variant} (${starsFor(m.id) ? starsFor(m.id) + "★" : "unrated"})`).join(", ")}`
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

  function projectJsonFor(project, groups) {
    return {
      schema: "mockup-hub/project@1",
      id: project.id,
      name: project.name,
      createdAt: project.createdAt || nowIso(),
      initialPrompt: project.initialPrompt || "",
      groups: groups.map((g, i) => ({ id: g.id, name: g.name, order: i, createdAt: g.createdAt || nowIso() })),
    };
  }

  function recalcGroup(projectId, group) {
    const gens = Object.values(state.generations)
      .filter((g) => g.projectId === projectId && g.groupId === group.id)
      .sort((a, b) => a.index - b.index);
    const withMockups = gens.filter((g) => mockupsOfGeneration(projectId, group.id, g.index).length > 0);
    for (const gen of gens) {
      if (!withMockups.includes(gen)) delete state.generations[gen.key];
    }
    const latest = withMockups[withMockups.length - 1] || null;
    group.latestGeneration = latest ? latest.index : 0;
    group.nextGeneration = group.latestGeneration + 1;
    if (group.baseMockupId && !state.mockups[group.baseMockupId]) group.baseMockupId = null;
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

      const pgroups = normalizeGroupList(projectJson.groups || []);
      const groupsRoot = path.join(root, "groups");
      let extraGroups = false;
      if (isDir(groupsRoot)) {
        for (const entry of fs.readdirSync(groupsRoot, { withFileTypes: true })) {
          if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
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

        const files = htmlFiles(gRoot);
        for (const file of files) {
          const sidecar = sidecarFor(file);
          if (!isFile(sidecar)) continue; // sidecar is required
          const meta = readJsonFile(sidecar);
          if (!meta) continue;
          const rel = path.relative(root, file).split(path.sep).join("/");
          const genDir = path.relative(gRoot, path.dirname(file)).split(path.sep)[0] || "";
          const genMatch = genDir.match(/^gen-(\d+)$/i);
          const generation = num(meta.generation) ?? (genMatch ? Number(genMatch[1]) : null) ?? 1;
          const variant = String(meta.variant || path.basename(file).replace(/\.html?$/i, ""));
          const mode = MODES.has(meta.mode) ? String(meta.mode) : generation === 1 ? "initial" : "fresh";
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
    const stars = review && Number.isInteger(review.stars) ? review.stars : null;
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
      stars,
      messages: (review?.messages || []).slice(),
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
    const latest = generations[generations.length - 1] || null;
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
      generationCount: generations.length,
      baseMockupId: group.baseMockupId || null,
      ratingContextIds: group.ratingContextIds || [],
      implementationMockupId: group.implementationMockupId || null,
      queuedForImplementation: Boolean(group.implementationMockupId && state.mockups[group.implementationMockupId]),
      queuedAt: group.queuedAt || null,
      unread: Boolean(group.hibernated && group.latestGeneration > (group.seenGeneration || 0)),
      latestWinnerId: latest?.winnerId || null,
      mockupCount: generations.reduce((n, g) => n + g.mockups.length, 0),
      generations,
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
    };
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
      now: nowIso(),
      projects,
      counts: {
        projects: projects.length,
        groups: groups.length,
        mockups: mockups.length,
        unrated: mockups.filter((m) => m.stars == null).length,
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

  function createProject({ name, id, groups, initialPrompt } = {}) {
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

    const groupList = normalizeGroupList(
      typeof groups === "string" ? groups.split(",") : Array.isArray(groups) ? groups : []
    );
    const project = {
      id: projectId,
      name: cleanName,
      slug: projectId,
      root: `projects/${projectId}`,
      initialPrompt: String(initialPrompt || ""),
      groups: groupList.map((g) => g.id),
      createdAt: nowIso(),
    };
    fs.mkdirSync(projectRoot(project), { recursive: true });
    fs.mkdirSync(iterationDir(project), { recursive: true });
    writeJsonAtomic(projectJsonPath(project), projectJsonFor(project, groupList));
    state.projects[projectId] = project;
    for (const g of groupList) ensureGroup(projectId, g);

    const entries = groupList.map((g) => ({
      id: g.id,
      name: g.name,
      mode: "initial",
      hasData: true,
      targetGeneration: 1,
      currentGeneration: 0,
      targetDir: path.join(projectRoot(project), "groups", g.id, "gen-001"),
      currentMockups: [],
      notes: [],
    }));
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
    recordEvent("project.create", { projectId, groups: groupList.length });
    saveState();
    return snapshot();
  }

  function renameProject(projectId, name) {
    const project = requireProject(projectId);
    const cleanName = String(name || "").trim();
    if (!cleanName) throw new Error("name is required");
    const oldMd = projectMdPath(project);
    const oldProjectJson = readJsonFile(projectJsonPath(project)) || projectJsonFor(project, projectGroups(project));
    project.name = cleanName;
    oldProjectJson.name = cleanName;
    writeJsonAtomic(projectJsonPath(project), oldProjectJson);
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

  function addGroup(projectId, name) {
    const project = requireProject(projectId);
    const cleanName = String(name || "").trim();
    if (!cleanName) throw new Error("name is required");
    const base = slugify(cleanName, "group");
    let id = base;
    let n = 2;
    while (state.groups[groupKey(projectId, id)]) id = `${base}-${n++}`;
    const groupList = projectGroups(project).map((g) => ({ id: g.id, name: g.name, createdAt: g.createdAt }));
    groupList.push({ id, name: cleanName, createdAt: nowIso() });
    ensureGroup(projectId, { id, name: cleanName, order: groupList.length - 1 });
    project.groups = groupList.map((g) => g.id);
    fs.mkdirSync(path.join(projectRoot(project), "groups", id), { recursive: true });
    writeJsonAtomic(projectJsonPath(project), projectJsonFor(project, groupList));
    writeProjectMd(project);
    recordEvent("group.add", { projectId, groupId: id });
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

  function setRating(mockupIdValue, stars) {
    const { m, project } = requireMockup(mockupIdValue);
    const review = state.reviews[m.id] || (state.reviews[m.id] = { stars: null, messages: [], updatedAt: nowIso() });
    if (stars === null || stars === undefined || Number(stars) === 0) {
      review.stars = null;
    } else {
      const n = Number(stars);
      if (!Number.isInteger(n) || n < 1 || n > 5) throw new Error("stars must be 1–5");
      review.stars = n;
    }
    review.updatedAt = nowIso();
    writeProjectMd(project);
    recordEvent("rating", { mockupId: m.id, stars: review.stars });
    saveState();
    return snapshot();
  }

  function addFeedback(mockupIdValue, text) {
    const { m, project } = requireMockup(mockupIdValue);
    const clean = String(text || "").trim();
    if (!clean) throw new Error("text is required");
    if (clean.length > 4000) throw new Error("feedback is too long");
    const review = state.reviews[m.id] || (state.reviews[m.id] = { stars: null, messages: [], updatedAt: nowIso() });
    review.messages.push({
      id: "msg_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 6),
      text: clean,
      createdAt: nowIso(),
    });
    review.updatedAt = nowIso();
    writeProjectMd(project);
    recordEvent("feedback", { mockupId: m.id, text: clean });
    saveState();
    return snapshot();
  }

  function pickWinner(mockupIdValue) {
    const { m, project, group } = requireMockup(mockupIdValue);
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
      stars: starsFor(mockup.id),
    };
  }

  function queueForImplementation(projectId, groupId, mockupId) {
    const project = requireProject(projectId);
    const group = requireGroup(project, groupId);
    const mockup = mockupId ? state.mockups[String(mockupId)] : winnerOf(group);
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

  function buildImplementationJson(project, iteration) {
    const queue = implementationQueue(project);
    return {
      schema: "mockup-hub/iteration@1",
      iteration,
      kind: "implementation",
      project: {
        id: project.id,
        name: project.name,
        root: projectRoot(project),
        initialPrompt: project.initialPrompt || "",
      },
      files: {
        project: projectJsonPath(project),
        md: projectMdPath(project),
        iteration: path.join(iterationDir(project), pad3(iteration) + ".json"),
        agents: agentsPath(),
        skill: skillPath(),
      },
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
      implementation: queue.map((item) => ({
        groupId: item.groupId,
        groupName: item.groupName,
        mockupId: item.mockupId,
        variant: item.variant,
        title: item.title,
        file: item.fileAbs,
        url: item.url,
        stars: item.stars,
        messages: item.messages,
        notes: item.notes,
        queuedAt: item.queuedAt,
      })),
      groups: [],
      registration: {},
      createdAt: nowIso(),
    };
  }

  function writeImplementationIteration(project) {
    const queue = implementationQueue(project);
    if (!queue.length) throw new Error("no groups are queued for implementation");
    const iteration = nextIterationNumber(project);
    const json = buildImplementationJson(project, iteration);
    const file = writeIterationFile(project, json);
    state.iterations[project.id] = {
      latest: iteration,
      latestFile: path.relative(projectRoot(project), file).split(path.sep).join("/"),
      activePrompt: buildPrompt(json),
      kind: "implementation",
      summary: json.summary,
      updatedAt: json.createdAt,
    };
    writeProjectMd(project);
    recordEvent("implementation", { projectId: project.id, iteration, queued: queue.length });
    saveState();
    return {
      ...snapshot(),
      iteration,
      kind: "implementation",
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
    const groupList = projectGroups(project).map((g) => ({ id: g.id, name: g.name, createdAt: g.createdAt }));
    groupList.push({ id, name: String(name), createdAt: nowIso() });
    group = ensureGroup(project.id, { id, name: String(name), order: groupList.length - 1 });
    project.groups = groupList.map((g) => g.id);
    writeJsonAtomic(projectJsonPath(project), projectJsonFor(project, groupList));
    return group;
  }

  function isHibernated(project, group) {
    return Boolean(state.groups[groupKey(project.id, group.id)]?.hibernated);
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
          stars: starsFor(m.id),
          hidden: Boolean(m.hidden),
        })),
      });
    }

    if (kind === "project-fresh") {
      const entries = allGroups.map((group) => {
        const info = groupState.get(group.id);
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
        };
      });
      const iteration = nextIterationNumber(project);
      const json = buildIterationJson({
        project,
        kind,
        iteration,
        entries,
        projectNote: String(payload.projectNote || ""),
      });
      json.createdAt = nowIso();
      for (const group of allGroups) {
        group.baseMockupId = null;
        group.ratingContextIds = [];
      }
      const file = writeIterationFile(project, json);
      setIterationState(project, json, file);
      writeProjectMd(project);
      recordEvent("iteration", { projectId, iteration, kind, queued: 0 });
      saveState();
      return {
        ...snapshot(),
        iteration,
        kind,
        file: path.relative(rootDir, file).split(path.sep).join("/"),
        json,
      };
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
      const mockupId = choice.mockupId ? String(choice.mockupId) : winnerOf(group)?.id || null;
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
          stars: starsFor(mockup.id),
        },
      });
    }

    const remainingGroups = allGroups.filter((group) => !queuedGroupIds.has(group.id));
    const generationEntries = [];
    for (const group of remainingGroups) {
      const info = groupState.get(group.id);
      const choice = selectedById.get(group.id);
      const mode = choice && String(choice.mode || "") !== "skip" ? String(choice.mode) : "skip";
      if (mode === "skip" || !MODES.has(mode) || mode === "initial") {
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

      const note = String(choice.note || "").trim();
      if (mode === "evolve") {
        const winner = winnerOf(group);
        if (!winner) throw new Error(`"${group.name}" has no picked winner to evolve from`);
        generationEntries.push({
          id: group.id,
          name: group.name,
          mode,
          hasData: true,
          targetGeneration: info.targetGeneration,
          currentGeneration: info.latest,
          targetDir: info.targetDir,
          base: {
            id: winner.id,
            variant: winner.variant,
            file: path.join(projectRoot(project), winner.file),
            stars: starsFor(winner.id),
            messages: (reviewsFor(winner.id)?.messages || []).map((m) => m.text),
          },
          notes: note ? [note] : [],
          currentMockups: info.currentMockups,
        });
      } else if (mode === "ratings") {
        const rated = latestGenerationMockups(group).filter((m) => starsFor(m.id) != null);
        if (!rated.length) throw new Error(`"${group.name}" has no rated mockups for ratings mode`);
        generationEntries.push({
          id: group.id,
          name: group.name,
          mode,
          hasData: true,
          targetGeneration: info.targetGeneration,
          currentGeneration: info.latest,
          targetDir: info.targetDir,
          ratings: rated.map((m) => ({
            id: m.id,
            variant: m.variant,
            file: path.join(projectRoot(project), m.file),
            stars: starsFor(m.id),
            messages: (reviewsFor(m.id)?.messages || []).map((msg) => msg.text),
          })),
          notes: note ? [note] : [],
          currentMockups: info.currentMockups,
        });
      } else {
        generationEntries.push({
          id: group.id,
          name: group.name,
          mode: "fresh",
          hasData: true,
          targetGeneration: info.targetGeneration,
          currentGeneration: info.latest,
          targetDir: info.targetDir,
          notes: note ? [note] : [],
          currentMockups: info.currentMockups,
        });
      }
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

    const iteration = nextIterationNumber(project);
    const json = buildIterationJson({
      project,
      kind,
      iteration,
      entries,
      projectNote: "",
    });
    json.createdAt = nowIso();

    // Record planned context for groups that will generate; queued groups keep
    // the queued mockup as their base.
    for (const group of remainingGroups) {
      const entry = entries.find((e) => e.id === group.id);
      if (!entry) continue;
      if (entry.mode === "evolve" && entry.base) {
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

    const file = writeIterationFile(project, json);
    setIterationState(project, json, file);
    writeProjectMd(project);
    recordEvent("iteration", { projectId, iteration, kind, queued: queueEntries.length });
    saveState();
    return {
      ...snapshot(),
      iteration,
      kind,
      file: path.relative(rootDir, file).split(path.sep).join("/"),
      json,
    };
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
        const review = next.reviews[newId] || (next.reviews[newId] = { stars: null, messages: [], updatedAt: nowIso() });
        if (Number.isInteger(Number(legacyReview.stars))) review.stars = Number(legacyReview.stars);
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
        const review = next.reviews[target.id] || (next.reviews[target.id] = { stars: null, messages: [], updatedAt: nowIso() });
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

    state = isV2State(rawState) ? normalizeState(rawState) : freshState();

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
    setRating,
    addFeedback,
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
