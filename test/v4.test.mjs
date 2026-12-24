import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { API_VERSION, createStore } from "../lib/store.mjs";
import "../public/plan.js"; // sets globalThis.Plan

const pad3 = (n) => String(n).padStart(3, "0");

function workspace(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mockup-hub-v4-"));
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
  let snap = ws.store.createProject({ name: "V4 Project", groups: groups.join(","), initialPrompt: "redo it", appPath });
  const project = projectOf(snap);
  for (const g of project.groups) for (const v of variants) addFiles(ws.root, project, g.id, 1, v);
  ws.store.scan(true);
  return { ...ws, project: projectOf(ws.store.snapshot()) };
}

const { Plan } = globalThis;
const iterate = (store, project, choice) => store.saveIteration(project.id, { kind: "iterate", groups: [{ id: "sidebar", mode: "fresh", ...choice }] });
const sidebar = (result) => result.json.groups.find((g) => g.id === "sidebar");

/* -------------------------------------------------------------- reference */

test("a pinned reference is saved, survives new generations and a restart, and can be cleared", (t) => {
  const { root, store, project } = seed(t);
  const id = variantOf(groupOf(store.snapshot(), "sidebar"), 1, "B").id;
  assert.equal(groupOf(store.snapshot(), "sidebar").referenceMockupId, null);
  store.setGroupReference(project.id, "sidebar", id);
  addFiles(root, project, "sidebar", 2, "A");
  store.scan(true);
  assert.equal(groupOf(store.snapshot(), "sidebar").referenceMockupId, id);
  assert.equal(groupOf(createStore(root).snapshot(), "sidebar").referenceMockupId, id);
  assert.equal(groupOf(store.setGroupReference(project.id, "sidebar", null), "sidebar").referenceMockupId, null);
});

test("a reference must be in the group, and is dropped when its file is deleted", (t) => {
  const { root, store, project } = seed(t);
  const snap = store.snapshot();
  const mine = variantOf(groupOf(snap, "sidebar"), 1, "B").id;
  const other = variantOf(groupOf(snap, "editor"), 1, "A").id;
  assert.throws(() => store.setGroupReference(project.id, "sidebar", other), /not found/);
  assert.throws(() => store.setGroupReference(project.id, "sidebar", "mk_nope"), /not found/);
  store.setGroupReference(project.id, "sidebar", mine);
  const dir = path.join(root, "projects", project.slug, "groups", "sidebar", "gen-001");
  fs.rmSync(path.join(dir, "B.html"));
  fs.rmSync(path.join(dir, "B.json"));
  store.scan(true);
  assert.equal(groupOf(store.snapshot(), "sidebar").referenceMockupId, null);
});

test("the snapshot names its API version, so the page can ask for a restart", (t) => {
  assert.equal(workspace(t).store.snapshot().api, API_VERSION);
});

/* ------------------------------------------------------------------ ideas */

test("ideas reach the JSON and the prompt; a blank one is the agent's choice", (t) => {
  const { store, project } = seed(t);
  const result = iterate(store, project, { variantCount: 3, ideas: [" Light\n mode ", "", "Denser", "past the count"] });
  assert.deepEqual(sidebar(result).ideas, [
    { variant: "A", idea: "Light mode" },
    { variant: "B", idea: null },
    { variant: "C", idea: "Denser" },
  ]);
  assert.equal(sidebar(result).variety, undefined);
  const { prompt } = projectOf(result).prompt;
  assert.match(prompt, /A: Light mode\n\s+B: your choice\n\s+C: Denser/);
  assert.doesNotMatch(prompt, /past the count/);
});

test("without ideas the agent is told it may choose, except for one variant or a quick fix", (t) => {
  const { store, project } = seed(t);
  const free = iterate(store, project, { variantCount: 4, ideas: ["", " "] });
  assert.equal(sidebar(free).ideas, undefined);
  assert.match(sidebar(free).variety, /up to you/);
  assert.match(projectOf(free).prompt.prompt, /clearly different/);
  assert.equal(sidebar(iterate(store, project, { variantCount: 1 })).variety, undefined);
  store.pickWinner(variantOf(groupOf(store.snapshot(), "sidebar"), 1, "A").id);
  assert.equal(sidebar(iterate(store, project, { mode: "revise", note: "Fix the title", variantCount: 2 })).variety, undefined);
  assert.throws(() => iterate(store, project, { ideas: ["x".repeat(301)] }), /too long/);
});

test("a picked winner counts as judged when working from verdicts", (t) => {
  const { store, project } = seed(t);
  const group = groupOf(store.snapshot(), "sidebar");
  store.pickWinner(variantOf(group, 1, "A").id);
  store.setVerdict(variantOf(group, 1, "B").id, "strong");
  const { ratings } = sidebar(iterate(store, project, { mode: "ratings" }));
  assert.deepEqual(ratings.map((r) => [r.variant, Boolean(r.winner)]), [["A", true], ["B", false]]);
});

/* ------------------------------------------------------------ suggestions */

const design = (variant, verdict = null, extra = {}) => ({ id: variant, variant, verdict, winner: false, messages: [], keeps: [], ...extra });
const groupWith = (...mockups) => ({ baseline: null, generations: [{ index: 1, mockups }] });
const titles = (group) => Plan.rounds(group).map((r) => r.title);

test("suggested rounds follow the verdicts", () => {
  assert.deepEqual(titles(groupWith(design("A"), design("B"))), []);
  assert.deepEqual(titles(groupWith(design("A", "strong"), design("B", "strong"), design("C", "reject"))), ["Merge A and B", "Push each one further", "Try something new"]);
  assert.deepEqual(titles(groupWith(design("A", "maybe"), design("B", "reject"))), ["Rescue A", "Try something new"]);
  assert.deepEqual(titles(groupWith(design("A", "reject"), design("B", "reject"))), ["Try something new"]);
  assert.deepEqual(titles(groupWith(design("A", null, { winner: true, messages: [{ text: "Bigger" }] }), design("B", "strong"))), ["Refine A", "Just fix A", "Blend A and B"]);
  assert.deepEqual(titles({ baseline: null, generations: [] }), []);
});

test("the drafted note quotes comments and keeps", () => {
  const group = groupWith(design("A", null, { winner: true, messages: [{ text: "Tighter header." }] }), design("B", "reject", { keeps: [{ id: "k", label: "queue panel" }] }));
  assert.equal(Plan.rounds(group)[0].note, "Keep A as the base. On A: “Tighter header”. Keep from B: “queue panel”. Avoid what B does.");
});

test("every suggested round is accepted by the server and has one idea per design", (t) => {
  const verdictSets = [["strong", "strong", "reject"], ["maybe", "maybe", "reject"], ["reject", "reject", "reject"], ["strong", null, "maybe"]];
  for (const verdicts of verdictSets) {
    for (const pick of [false, true]) {
      const { store, project } = seed(t);
      const { mockups } = genOf(groupOf(store.snapshot(), "sidebar"), 1);
      mockups.forEach((m, i) => verdicts[i] && store.setVerdict(m.id, verdicts[i]));
      store.addFeedback(mockups[0].id, "Tighter header ".repeat(40));
      if (pick) store.pickWinner(mockups[0].id);
      const group = groupOf(store.snapshot(), "sidebar");
      const rounds = Plan.rounds(group);
      assert.ok(rounds.length >= 1 && rounds.length <= 3);
      for (const r of rounds) {
        for (const count of Plan.COUNTS) {
          const ideas = Plan.ideas(group, { from: r.from, round: r.id, count });
          assert.equal(ideas.length, count);
          assert.ok(ideas.every(Boolean));
          const entry = sidebar(iterate(store, project, { mode: r.from, note: r.note, variantCount: count, ideas }));
          assert.equal(entry.mode, r.from);
          assert.equal(entry.ideas.length, count);
        }
      }
    }
  }
});
