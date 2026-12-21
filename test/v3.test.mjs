import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createStore } from "../lib/store.mjs";

const pad3 = (n) => String(n).padStart(3, "0");

function workspace(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mockup-hub-v3-"));
  fs.mkdirSync(path.join(root, "data"), { recursive: true });
  fs.writeFileSync(path.join(root, "hub.config.json"), JSON.stringify({ title: "Test Hub", port: 4320 }));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return { root, store: createStore(root) };
}

const projectOf = (snap) => snap.projects[0];
const groupOf = (snap, id) => projectOf(snap).groups.find((g) => g.id === id);
const genOf = (group, index) => group.generations.find((g) => g.index === index);
const variantOf = (group, generation, variant) => genOf(group, generation).mockups.find((m) => m.variant === variant);

function addFiles(root, project, groupId, generation, variant, extra = {}) {
  const dir = path.join(root, "projects", project.slug, "groups", groupId, `gen-${pad3(generation)}`);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${variant}.html`), `<!doctype html><h1>${groupId} ${variant}</h1>`);
  const meta = {
    schema: "mockup-hub/mockup@1",
    project: project.id,
    group: groupId,
    iteration: extra.iteration ?? Math.max(0, generation - 1),
    generation,
    variant,
    mode: extra.mode || (generation === 1 ? "initial" : "fresh"),
    parentMockupId: null,
    sourceMockupIds: [],
    title: `${groupId} ${variant}`,
    agent: "test",
    notes: `note ${variant}`,
    ...(extra.changes ? { changes: extra.changes } : {}),
    ...(extra.baseline ? { baseline: true } : {}),
    createdAt: new Date().toISOString(),
  };
  fs.writeFileSync(path.join(dir, `${variant}.json`), JSON.stringify(meta, null, 2));
  return dir;
}

function seed(t, { groups = ["Sidebar", "Editor"], variants = ["A", "B", "C"], appPath } = {}) {
  const ws = workspace(t);
  let snap = ws.store.createProject({ name: "V3 Project", groups: groups.join(","), initialPrompt: "redo it", appPath });
  const project = projectOf(snap);
  for (const g of project.groups) for (const v of variants) addFiles(ws.root, project, g.id, 1, v);
  ws.store.scan(true);
  return { ...ws, project: projectOf(ws.store.snapshot()) };
}

function readProjectJson(root, project) {
  return JSON.parse(fs.readFileSync(path.join(root, "projects", project.slug, "project.json"), "utf8"));
}

function readEvents(root) {
  return fs
    .readFileSync(path.join(root, "data", "events.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));
}

/* ------------------------------------------------------------------ verdicts */

test("stars in an existing v2 state migrate to verdicts and keep legacyStars", (t) => {
  const { root, store, project } = seed(t);
  const snap = store.snapshot();
  const ids = ["A", "B", "C"].map((v) => variantOf(groupOf(snap, "sidebar"), 1, v).id);
  const statePath = path.join(root, "data", "state.json");
  const raw = JSON.parse(fs.readFileSync(statePath, "utf8"));
  raw.reviews[ids[0]] = { stars: 5, messages: [], updatedAt: "x" };
  raw.reviews[ids[1]] = { stars: 3, messages: [], updatedAt: "x" };
  raw.reviews[ids[2]] = { stars: 1, messages: [], updatedAt: "x" };
  fs.writeFileSync(statePath, JSON.stringify(raw));

  const reopened = createStore(root).snapshot();
  const g = groupOf(reopened, "sidebar");
  assert.equal(variantOf(g, 1, "A").verdict, "strong");
  assert.equal(variantOf(g, 1, "A").legacyStars, 5);
  assert.equal(variantOf(g, 1, "B").verdict, "maybe");
  assert.equal(variantOf(g, 1, "C").verdict, "reject");
  const saved = JSON.parse(fs.readFileSync(statePath, "utf8"));
  assert.equal("stars" in saved.reviews[ids[0]], false);
  assert.ok(project);
});

test("setVerdict validates, clears with null, and logs project + group", (t) => {
  const { root, store } = seed(t);
  const a = variantOf(groupOf(store.snapshot(), "sidebar"), 1, "A");
  assert.throws(() => store.setVerdict(a.id, "great"), /verdict must be/);
  let snap = store.setVerdict(a.id, "reject");
  assert.equal(variantOf(groupOf(snap, "sidebar"), 1, "A").verdict, "reject");
  snap = store.setVerdict(a.id, null);
  assert.equal(variantOf(groupOf(snap, "sidebar"), 1, "A").verdict, null);
  store.addFeedback(a.id, "too busy");
  const events = readEvents(root);
  const verdict = events.find((e) => e.type === "verdict");
  const feedback = events.find((e) => e.type === "feedback");
  for (const e of [verdict, feedback]) {
    assert.equal(e.projectId, "v3-project");
    assert.equal(e.groupId, "sidebar");
    assert.equal(e.generation, 1);
  }
  // back-compat: stars map to a verdict
  snap = store.setRating(a.id, 4);
  assert.equal(variantOf(groupOf(snap, "sidebar"), 1, "A").verdict, "strong");
});

/* ---------------------------------------------------------- iteration drafts */

test("an unconsumed iteration is reused when identical and rewritten in place when changed", (t) => {
  const { root, store, project } = seed(t);
  const plan = (note) => ({ kind: "iterate", groups: [{ id: "sidebar", mode: "fresh", note }] });
  const first = store.saveIteration(project.id, plan("bolder"));
  assert.equal(first.iteration, 1);
  const again = store.saveIteration(project.id, plan("bolder"));
  assert.equal(again.iteration, 1);
  assert.equal(again.reused, true);
  const changed = store.saveIteration(project.id, plan("calmer"));
  assert.equal(changed.iteration, 1);
  assert.equal(changed.overwrote, true);
  const iterDir = path.join(root, "projects", project.slug, "iterations");
  assert.deepEqual(fs.readdirSync(iterDir).sort(), ["000.json", "001.json"]);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(iterDir, "001.json"), "utf8")).groups.find((g) => g.id === "sidebar").notes, ["calmer"]);
  assert.equal(projectOf(changed).prompt.replaceable, true);

  // Once the agent registers a mockup against 001, the next save is 002.
  addFiles(root, projectOf(changed), "sidebar", 2, "A", { iteration: 1 });
  store.scan(true);
  assert.equal(projectOf(store.snapshot()).prompt.consumed, true);
  const next = store.saveIteration(project.id, plan("calmer"));
  assert.equal(next.iteration, 2);
});

test("an identical implementation handoff is reused; a different one gets a new file", (t) => {
  const { store, project } = seed(t);
  const snap = store.snapshot();
  store.queueForImplementation(project.id, "sidebar", variantOf(groupOf(snap, "sidebar"), 1, "A").id);
  const one = store.saveImplementation(project.id);
  const two = store.saveImplementation(project.id);
  assert.equal(two.iteration, one.iteration);
  assert.equal(two.reused, true);
  store.queueForImplementation(project.id, "editor", variantOf(groupOf(snap, "editor"), 1, "B").id);
  const three = store.saveImplementation(project.id);
  assert.equal(three.iteration, one.iteration + 1);
});

/* ------------------------------------------------------ counts, rules, fidelity */

test("variantCount, changeBudget, fidelity and rules reach the JSON and the prompt", (t) => {
  const { root, store, project } = seed(t);
  store.addRule(project.id, { text: "No gradients." });
  store.addRule(project.id, { text: "Sidebar keeps every current button.", groupId: "sidebar" });
  store.setGroupFidelity(project.id, "sidebar", "keep-function");
  const result = store.saveIteration(project.id, {
    kind: "iterate",
    groups: [
      { id: "sidebar", mode: "fresh", variantCount: 5, changeBudget: "1-element" },
      { id: "editor", mode: "fresh" },
    ],
  });
  const sidebar = result.json.groups.find((g) => g.id === "sidebar");
  const editor = result.json.groups.find((g) => g.id === "editor");
  assert.equal(result.json.schema, "mockup-hub/iteration@2");
  assert.equal(sidebar.variantCount, 5);
  assert.equal(sidebar.changeBudget.id, "1-element");
  assert.match(sidebar.changeBudget.meaning, /exactly 1/);
  assert.equal(sidebar.fidelity.id, "keep-function");
  assert.deepEqual(sidebar.rules, ["No gradients.", "Sidebar keeps every current button."]);
  assert.deepEqual(editor.rules, ["No gradients."]);
  assert.equal(editor.variantCount, 4);
  assert.deepEqual(result.json.rules, ["No gradients."]);
  assert.match(sidebar.assetsRelative, /^\.\.\/\.\.\/\.\.\/assets\/$/);
  const prompt = projectOf(result).prompt.prompt;
  assert.match(prompt, /Sidebar — mode fresh — 5 variants — 1 element each — fidelity keep-function/);
  assert.match(prompt, /Rules \(must follow/);
  assert.match(prompt, /- No gradients\./);

  const pj = readProjectJson(root, project);
  assert.equal(pj.rules.length, 2);
  assert.equal(pj.groups.find((g) => g.id === "sidebar").fidelity, "keep-function");
  assert.throws(() => store.addRule(project.id, { text: "  " }), /required/);
  const ruleId = pj.rules[0].id;
  const after = store.removeRule(project.id, ruleId);
  assert.equal(projectOf(after).rules.length, 1);
});

test("project.json fields survive scan, rename and addGroup", (t) => {
  const { root, store, project } = seed(t);
  store.addRule(project.id, { text: "Dark only." });
  store.setGroupFidelity(project.id, "editor", "keep-layout");
  store.setProjectApp(project.id, "D:/apps/thing");
  store.setProjectStatus(project.id, "archived");
  store.renameProject(project.id, "Renamed");
  store.addGroup(project.id, "Footer");
  store.scan(true);
  const pj = readProjectJson(root, project);
  assert.equal(pj.name, "Renamed");
  assert.equal(pj.status, "archived");
  assert.deepEqual(pj.app, { path: "D:/apps/thing" });
  assert.equal(pj.rules[0].text, "Dark only.");
  assert.equal(pj.groups.find((g) => g.id === "editor").fidelity, "keep-layout");
  assert.ok(pj.groups.some((g) => g.id === "footer"));
  // a fresh store reading the same files agrees
  const view = projectOf(createStore(root).snapshot());
  assert.equal(view.status, "archived");
  assert.equal(view.groups.find((g) => g.id === "editor").fidelity, "keep-layout");
});

test("status flips to done on implementation and back to active on a new iteration", (t) => {
  const { store, project } = seed(t);
  assert.equal(projectOf(store.snapshot()).status, "active");
  assert.throws(() => store.setProjectStatus(project.id, "paused"), /status must be/);
  const snap = store.snapshot();
  store.queueForImplementation(project.id, "sidebar", variantOf(groupOf(snap, "sidebar"), 1, "A").id);
  store.saveImplementation(project.id);
  assert.equal(projectOf(store.snapshot()).status, "done");
  store.saveIteration(project.id, { kind: "iterate", groups: [{ id: "editor", mode: "fresh" }] });
  assert.equal(projectOf(store.snapshot()).status, "active");
});

/* ------------------------------------------------------------------ baseline */

test("a project with an app path asks for baselines; gen-000 is a reference, never latest", (t) => {
  const ws = workspace(t);
  let snap = ws.store.createProject({ name: "Base", groups: "Sidebar", appPath: "D:/apps/notes", variantCount: 5 });
  let project = projectOf(snap);
  const initial = JSON.parse(fs.readFileSync(path.join(ws.root, "projects", project.slug, "iterations", "000.json"), "utf8"));
  const g0 = initial.groups[0];
  assert.equal(g0.variantCount, 5);
  assert.equal(g0.baseline.required, true);
  assert.match(g0.baseline.file, /gen-000[\\/]current\.html$/);
  assert.ok(initial.registration.baselineCommand.includes("--baseline"));
  assert.match(project.prompt.prompt, /Baseline first/);

  addFiles(ws.root, project, "sidebar", 0, "current", { baseline: true, iteration: 0, mode: "baseline" });
  ws.store.scan(true);
  snap = ws.store.snapshot();
  let sidebar = groupOf(snap, "sidebar");
  assert.equal(sidebar.latestGeneration, 0);
  assert.equal(sidebar.generationCount, 0);
  assert.ok(sidebar.baseline);
  assert.equal(sidebar.baseline.baseline, true);
  assert.throws(() => ws.store.pickWinner(sidebar.baseline.id), /baseline/);
  assert.throws(() => ws.store.setVerdict(sidebar.baseline.id, "strong"), /baseline/);
  ws.store.addFeedback(sidebar.baseline.id, "This is how it looks today.");

  for (const v of ["A", "B"]) addFiles(ws.root, project, "sidebar", 1, v);
  ws.store.scan(true);
  sidebar = groupOf(ws.store.snapshot(), "sidebar");
  assert.equal(sidebar.latestGeneration, 1);
  assert.equal(sidebar.generationCount, 1);
  const result = ws.store.saveIteration(project.id, { kind: "iterate", groups: [{ id: "sidebar", mode: "fresh" }] });
  const entry = result.json.groups[0];
  assert.equal(entry.targetGeneration, 2);
  assert.equal(entry.baseline.id, sidebar.baseline.id);
  assert.equal(entry.baseline.messages[0].text, "This is how it looks today.");

  const refresh = ws.store.saveIteration(project.id, {
    kind: "iterate",
    groups: [{ id: "sidebar", mode: "fresh", requestBaseline: true }],
  });
  assert.equal(refresh.json.groups[0].baseline.required, true);
});

test("requesting a baseline without an app path is rejected", (t) => {
  const { store, project } = seed(t);
  assert.throws(
    () => store.saveIteration(project.id, { kind: "iterate", groups: [{ id: "sidebar", mode: "fresh", requestBaseline: true }] }),
    /app path/
  );
});

/* ------------------------------------------------------------ revise / implicit */

test("revise uses the sole mockup of a one-variant generation as an implicit base", (t) => {
  const { root, store, project } = seed(t);
  let snap = store.snapshot();
  const a = variantOf(groupOf(snap, "sidebar"), 1, "A");
  assert.throws(
    () => store.saveIteration(project.id, { kind: "iterate", groups: [{ id: "sidebar", mode: "revise", note: "x" }] }),
    /no picked winner/
  );
  store.pickWinner(a.id);
  assert.throws(
    () => store.saveIteration(project.id, { kind: "iterate", groups: [{ id: "sidebar", mode: "revise", note: "" }] }),
    /quick fix/
  );
  const r1 = store.saveIteration(project.id, {
    kind: "iterate",
    groups: [{ id: "sidebar", mode: "revise", note: "remove the red line" }],
  });
  const e1 = r1.json.groups.find((g) => g.id === "sidebar");
  assert.equal(e1.variantCount, 1);
  assert.equal(e1.base.id, a.id);
  assert.equal(e1.suggestedVariant, "Ar2");

  addFiles(root, project, "sidebar", 2, "Ar2", { iteration: r1.iteration, mode: "revise" });
  store.scan(true);
  snap = store.snapshot();
  const sidebar = groupOf(snap, "sidebar");
  const ar2 = variantOf(sidebar, 2, "Ar2");
  assert.equal(sidebar.effectiveBaseId, ar2.id);
  assert.equal(sidebar.implicitBase, true);
  // no pick needed for the next quick fix or evolve
  const r2 = store.saveIteration(project.id, {
    kind: "iterate",
    groups: [{ id: "sidebar", mode: "revise", note: "attach the sidebar to the right" }],
  });
  const e2 = r2.json.groups.find((g) => g.id === "sidebar");
  assert.equal(e2.base.id, ar2.id);
  assert.equal(e2.suggestedVariant, "Ar3");
  // and queue defaults to it
  const q = store.queueForImplementation(project.id, "sidebar");
  assert.equal(groupOf(q, "sidebar").implementationMockupId, ar2.id);
});

/* ----------------------------------------------------- keeps, sources, refs, pins */

test("keep-tags feed combine mode, across generations", (t) => {
  const { store, project } = seed(t);
  const snap = store.snapshot();
  const a = variantOf(groupOf(snap, "sidebar"), 1, "A");
  const c = variantOf(groupOf(snap, "sidebar"), 1, "C");
  assert.throws(
    () => store.saveIteration(project.id, { kind: "iterate", groups: [{ id: "sidebar", mode: "combine" }] }),
    /no keep-tags/
  );
  store.addKeep(a.id, { label: "filters button right of search" });
  let after = store.addKeep(c.id, { label: "note preview", pin: { x: 400, y: 220, w: 300, h: 120, selector: "#preview" } });
  assert.equal(groupOf(after, "sidebar").keepCount, 2);
  const keepC = variantOf(groupOf(after, "sidebar"), 1, "C").keeps[0];
  assert.deepEqual(keepC.pin, { x: 400, y: 220, w: 300, h: 120, selector: "#preview", viewport: "desktop" });

  const result = store.saveIteration(project.id, { kind: "iterate", groups: [{ id: "sidebar", mode: "combine", note: "merge these" }] });
  const entry = result.json.groups.find((g) => g.id === "sidebar");
  assert.equal(entry.mode, "combine");
  assert.deepEqual(entry.keeps.map((k) => k.label), ["filters button right of search", "note preview"]);
  assert.ok(entry.keeps[1].file.endsWith("C.html"));
  assert.ok(entry.keeps[1].pin);
  assert.equal(result.json.registration.sidecar.sourceMockupIds.length, 2);

  const only = store.saveIteration(project.id, {
    kind: "iterate",
    groups: [{ id: "sidebar", mode: "combine", keepIds: [keepC.id] }],
  });
  assert.deepEqual(only.json.groups.find((g) => g.id === "sidebar").keeps.map((k) => k.label), ["note preview"]);

  after = store.removeKeep(c.id, keepC.id);
  assert.equal(groupOf(after, "sidebar").keepCount, 1);
});

test("fork into a new group seeds sources mode with cross-group files; references attach context", (t) => {
  const { store, project } = seed(t);
  let snap = store.snapshot();
  const sa = variantOf(groupOf(snap, "sidebar"), 1, "A");
  const eb = variantOf(groupOf(snap, "editor"), 1, "B");
  assert.throws(() => store.addGroup(project.id, "Bad", { sourceMockupIds: ["mk_nope"] }), /source mockup not found/);
  snap = store.addGroup(project.id, "Merged Wall", { sourceMockupIds: [sa.id, eb.id] });
  const merged = groupOf(snap, "merged-wall");
  assert.deepEqual(merged.seedSourceIds, [sa.id, eb.id]);

  store.pickWinner(eb.id);
  const result = store.saveIteration(project.id, {
    kind: "iterate",
    groups: [
      { id: "merged-wall", mode: "sources", variantCount: 5 },
      { id: "sidebar", mode: "fresh", referenceGroupIds: ["editor"] },
    ],
  });
  const entry = result.json.groups.find((g) => g.id === "merged-wall");
  assert.equal(entry.mode, "sources");
  assert.equal(entry.targetGeneration, 1);
  assert.deepEqual(entry.sources.map((s) => s.id), [sa.id, eb.id]);
  assert.deepEqual(entry.sources.map((s) => s.groupName), ["Sidebar", "Editor"]);
  const sidebar = result.json.groups.find((g) => g.id === "sidebar");
  assert.equal(sidebar.references[0].id, eb.id);
  assert.equal(sidebar.references[0].groupName, "Editor");

  assert.throws(
    () => store.saveIteration(project.id, { kind: "iterate", groups: [{ id: "sidebar", mode: "sources" }] }),
    /no source mockups/
  );
});

test("pinned feedback round-trips into iteration messages", (t) => {
  const { store, project } = seed(t);
  const snap = store.snapshot();
  const a = variantOf(groupOf(snap, "sidebar"), 1, "A");
  store.addFeedback(a.id, "Everything above here is perfect", { x: 10.4, y: 640, w: 1420, h: 2, selector: "main > section:nth-of-type(2)", snippet: "  QR   code  ", viewport: "desktop" });
  store.addFeedback(a.id, "plain note", { x: "nope" });
  store.pickWinner(a.id);
  const result = store.saveIteration(project.id, { kind: "iterate", groups: [{ id: "sidebar", mode: "evolve" }] });
  const msgs = result.json.groups.find((g) => g.id === "sidebar").base.messages;
  assert.deepEqual(msgs[0], {
    text: "Everything above here is perfect",
    pin: { x: 10, y: 640, w: 1420, h: 2, selector: "main > section:nth-of-type(2)", snippet: "QR code", viewport: "desktop" },
  });
  assert.deepEqual(msgs[1], { text: "plain note" });
});

/* ------------------------------------------------------- warnings, changes, assets */

test("scan reports hygiene warnings without fixing anything", (t) => {
  const { root, store, project } = seed(t);
  const groupsRoot = path.join(root, "projects", project.slug, "groups");
  fs.writeFileSync(path.join(groupsRoot, "gallery.css"), "body{}");
  fs.mkdirSync(path.join(groupsRoot, "sidebar", "round-3"), { recursive: true });
  fs.writeFileSync(path.join(groupsRoot, "sidebar", "gen-001", "orphan.html"), "<p>no sidecar</p>");
  fs.writeFileSync(path.join(groupsRoot, "sidebar", "gen-001", "broken.html"), "<p>x</p>");
  fs.writeFileSync(path.join(groupsRoot, "sidebar", "gen-001", "broken.json"), "{not json");
  store.scan(true);
  const kinds = projectOf(store.snapshot()).warnings.map((w) => w.kind).sort();
  assert.deepEqual(kinds, ["bad-sidecar", "no-sidecar", "odd-folder", "stray-file"]);
  assert.ok(fs.existsSync(path.join(groupsRoot, "gallery.css")));
});

test("sidecar changes flow into the view; assets folder exists and is in the JSON", (t) => {
  const { root, store, project } = seed(t);
  assert.ok(fs.existsSync(path.join(root, "projects", project.slug, "assets")));
  addFiles(root, project, "editor", 2, "A", { changes: ["moved filters right", "  ", "removed footer"] });
  store.scan(true);
  const m = variantOf(groupOf(store.snapshot(), "editor"), 2, "A");
  assert.deepEqual(m.changes, ["moved filters right", "removed footer"]);
  const result = store.saveIteration(project.id, { kind: "iterate", groups: [{ id: "sidebar", mode: "fresh" }] });
  assert.ok(result.json.files.assets.endsWith("assets"));
  assert.match(projectOf(result).prompt.prompt, /Shared assets/);
});
