import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createStore } from "../lib/store.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const pad3 = (n) => String(n).padStart(3, "0");

function workspace(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mockup-hub-test-"));
  fs.mkdirSync(path.join(root, "data"), { recursive: true });
  fs.writeFileSync(
    path.join(root, "hub.config.json"),
    JSON.stringify({ title: "Test Hub", port: 4320 }, null, 2)
  );
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return { root, store: createStore(root) };
}

function projectOf(snap) {
  return snap.projects[0];
}

function groupOf(snap, id) {
  return projectOf(snap).groups.find((g) => g.id === id);
}

function genOf(group, index) {
  return group.generations.find((g) => g.index === index);
}

function variantOf(group, generation, variant) {
  return genOf(group, generation).mockups.find((m) => m.variant === variant);
}

function addFiles(root, project, groupId, generation, variant, mode, extra = {}) {
  const dir = path.join(root, "projects", project.slug, "groups", groupId, `gen-${pad3(generation)}`);
  fs.mkdirSync(dir, { recursive: true });
  const html = path.join(dir, `${variant}.html`);
  fs.writeFileSync(html, `<!doctype html><html><body><h1>${groupId} ${variant}</h1></body></html>`);
  const meta = {
    schema: "mockup-hub/mockup@1",
    project: project.id,
    group: groupId,
    iteration: Math.max(0, generation - 1),
    generation,
    variant,
    mode: mode || (generation === 1 ? "initial" : "fresh"),
    parentMockupId: extra.parentMockupId || null,
    sourceMockupIds: extra.sourceMockupIds || [],
    title: `${groupId} ${variant}`,
    agent: "test",
    notes: extra.notes || `note ${variant}`,
    createdAt: new Date().toISOString(),
  };
  const sidecar = path.join(dir, `${variant}.json`);
  fs.writeFileSync(sidecar, JSON.stringify(meta, null, 2));
  return { dir, html, sidecar };
}

function seedProject(t, { groups = ["Sidebar", "Settings Modal", "Main Editor"], variants = ["A", "B", "C"] } = {}) {
  const ws = workspace(t);
  let snap = ws.store.createProject({
    name: "Notelimits UI Redesign December",
    groups: groups.join(","),
    initialPrompt: "redesign the sections",
  });
  const project = projectOf(snap);
  for (const group of project.groups) {
    for (const variant of variants) addFiles(ws.root, project, group.id, 1, variant);
  }
  ws.store.scan(true);
  snap = ws.store.snapshot();
  return { ...ws, snap, project: projectOf(snap) };
}

test("project create writes project.json, initial iteration JSON, MD, and groups", (t) => {
  const { root, store } = workspace(t);
  const snap = store.createProject({
    name: "Notelimits UI Redesign December",
    groups: "Sidebar,Settings Modal,Main Editor",
    initialPrompt: "redesign",
  });
  const project = projectOf(snap);
  assert.equal(project.id, "notelimits-ui-redesign-december");
  assert.deepEqual(project.groups.map((g) => g.id), ["sidebar", "settings-modal", "main-editor"]);
  assert.equal(project.prompt.kind, "initial");
  assert.match(project.prompt.file, /iterations\/000\.json$/);

  const projectJson = JSON.parse(fs.readFileSync(path.join(root, "projects", project.slug, "project.json"), "utf8"));
  assert.equal(projectJson.schema, "mockup-hub/project@1");
  assert.equal(projectJson.groups.length, 3);
  assert.ok(fs.existsSync(path.join(root, "projects", project.slug, "iterations", "000.json")));
  assert.ok(fs.existsSync(path.join(root, project.mdFile)));
  assert.match(project.prompt.prompt, /MOCKUP PROJECT/);
});

test("scan creates generations and tabs; verdict and feedback update state + MD", (t) => {
  const { root, store, project } = seedProject(t);
  let snap = store.snapshot();
  const sidebar = groupOf(snap, "sidebar");
  assert.equal(sidebar.generationCount, 1);
  assert.equal(sidebar.generations[0].mockups.length, 3);

  const a = variantOf(sidebar, 1, "A");
  snap = store.setVerdict(a.id, "strong");
  snap = store.addFeedback(a.id, "Keep the totals above the CTA.");
  const rated = variantOf(groupOf(snap, "sidebar"), 1, "A");
  assert.equal(rated.verdict, "strong");
  assert.equal(rated.feedbackCount, 1);

  const md = fs.readFileSync(path.join(root, projectOf(snap).mdFile), "utf8");
  assert.match(md, /#### A — strong/);
  assert.match(md, /Keep the totals above the CTA\./);
});

test("project view reports lastActivityAt and index counts; rating moves activity forward", async (t) => {
  const { store } = seedProject(t);
  let snap = store.snapshot();
  const before = projectOf(snap);
  assert.ok(before.lastActivityAt);
  assert.ok(before.lastActivityAt >= before.createdAt);
  assert.equal(before.groupCount, 3);
  assert.equal(before.mockupCount, 9);
  assert.equal(before.queuedCount, 0);

  await new Promise((r) => setTimeout(r, 15));
  const a = variantOf(groupOf(snap, "sidebar"), 1, "A");
  snap = store.setVerdict(a.id, "maybe");
  assert.ok(projectOf(snap).lastActivityAt > before.lastActivityAt);
});

test("unpick clears the winner and unhides siblings", (t) => {
  const { store } = seedProject(t);
  let snap = store.snapshot();
  const a = variantOf(groupOf(snap, "sidebar"), 1, "A");
  store.pickWinner(a.id);
  snap = store.unpickWinner(a.id);
  const sidebar = groupOf(snap, "sidebar");
  const gen = genOf(sidebar, 1);
  assert.equal(gen.winnerId, null);
  assert.equal(sidebar.latestWinnerId, null);
  assert.equal(gen.mockups.filter((m) => m.hidden || m.winner).length, 0);
  assert.throws(() => store.unpickWinner(a.id), /must be the picked winner/);
});

test("pick winner hides siblings and the next evolve target is the winner", (t) => {
  const { store, project } = seedProject(t);
  let snap = store.snapshot();
  const a = variantOf(groupOf(snap, "sidebar"), 1, "A");
  snap = store.setVerdict(a.id, "strong");
  snap = store.pickWinner(a.id);
  const sidebar = groupOf(snap, "sidebar");
  const gen = genOf(sidebar, 1);
  assert.equal(gen.winnerId, a.id);
  assert.deepEqual(
    gen.mockups.filter((m) => m.hidden).map((m) => m.variant).sort(),
    ["B", "C"]
  );

  const result = store.saveIteration(project.id, {
    kind: "iterate",
    groups: [{ id: "sidebar", mode: "evolve", note: "tighten totals" }],
  });
  const entry = result.json.groups.find((g) => g.id === "sidebar");
  assert.equal(entry.mode, "evolve");
  assert.equal(entry.base.id, a.id);
  assert.equal(entry.targetGeneration, 2);
  assert.ok(fs.existsSync(path.join(project.rootAbs, "groups", "sidebar", "gen-002")) === false);
});

test("ratings mode keeps rated siblings visible and lists them without a base", (t) => {
  const { store, project } = seedProject(t);
  let snap = store.snapshot();
  const a = variantOf(groupOf(snap, "settings-modal"), 1, "A");
  const c = variantOf(groupOf(snap, "settings-modal"), 1, "C");
  snap = store.setVerdict(a.id, "maybe");
  snap = store.setVerdict(c.id, "strong");

  const result = store.saveIteration(project.id, {
    kind: "iterate",
    groups: [{ id: "settings-modal", mode: "ratings", note: "more contrast" }],
  });
  const entry = result.json.groups.find((g) => g.id === "settings-modal");
  assert.equal(entry.mode, "ratings");
  assert.equal(entry.base, undefined);
  assert.deepEqual(entry.ratings.map((r) => r.id).sort(), [a.id, c.id].sort());
  const g = groupOf(result, "settings-modal");
  assert.deepEqual(g.ratingContextIds.sort(), [a.id, c.id].sort());
  assert.equal(genOf(g, 1).mockups.filter((m) => m.hidden).length, 0);
});

test("skip names groups with no data in the summary and prompt", (t) => {
  const { store, project } = seedProject(t);
  const snap = store.snapshot();
  const a = variantOf(groupOf(snap, "sidebar"), 1, "A");
  store.setVerdict(a.id, "strong");

  const result = store.saveIteration(project.id, {
    kind: "iterate",
    groups: [{ id: "sidebar", mode: "ratings", note: "" }],
  });
  assert.deepEqual(result.json.summary.withData.map((g) => g.id), ["sidebar"]);
  assert.deepEqual(result.json.summary.withoutData.map((g) => g.id).sort(), ["main-editor", "settings-modal"]);
  assert.equal(result.json.groups.find((g) => g.id === "main-editor").mode, "skip");
  const prompt = result.projects[0].prompt.prompt;
  assert.match(prompt, /do NOT iterate/);
  assert.match(prompt, /Main Editor/);
  assert.match(prompt, /Settings Modal/);
});

test("project-fresh sets every current group to fresh and preserves the project note", (t) => {
  const { store, project } = seedProject(t);
  const result = store.saveIteration(project.id, {
    kind: "project-fresh",
    projectNote: "Explore a bolder direction and add a command palette group.",
  });
  assert.equal(result.json.kind, "project-fresh");
  assert.equal(result.json.projectNote, "Explore a bolder direction and add a command palette group.");
  assert.ok(result.json.groups.every((g) => g.mode === "fresh" && g.hasData));
  assert.equal(result.json.summary.withoutData.length, 0);
  assert.match(result.projects[0].prompt.prompt, /MOCKUP PROJECT FRESH/);
});

test("hibernate/restore keeps data and reports unread mockups", (t) => {
  const { root, store, project } = seedProject(t);
  let snap = store.snapshot();
  snap = store.hibernateGroup(project.id, "sidebar");
  let sidebar = groupOf(snap, "sidebar");
  assert.equal(sidebar.hibernated, true);
  assert.equal(projectOf(snap).hibernated.includes("sidebar"), true);

  for (const v of ["D", "E"]) addFiles(root, projectOf(snap), "sidebar", 2, v, "fresh");
  store.scan(true);
  snap = store.snapshot();
  sidebar = groupOf(snap, "sidebar");
  assert.equal(sidebar.hibernated, true);
  assert.equal(sidebar.unread, true);
  assert.equal(sidebar.generationCount, 2);

  snap = store.restoreGroup(project.id, "sidebar");
  sidebar = groupOf(snap, "sidebar");
  assert.equal(sidebar.hibernated, false);
  assert.equal(sidebar.unread, false);
  assert.equal(sidebar.mockupCount, 5);
});

test("rename changes the MD filename and keeps paths valid", (t) => {
  const { root, store, project } = seedProject(t);
  const oldMd = path.join(root, project.mdFile);
  assert.ok(fs.existsSync(oldMd));
  const snap = store.renameProject(project.id, "Renamed Project");
  const renamed = projectOf(snap);
  assert.equal(renamed.name, "Renamed Project");
  assert.match(renamed.mdFile, /Renamed Project\.md$/);
  assert.ok(fs.existsSync(path.join(root, renamed.mdFile)));
  assert.equal(fs.existsSync(oldMd), false);
});

test("scan removes stale mockups and clears winner pointers", (t) => {
  const { root, store } = seedProject(t);
  let snap = store.snapshot();
  const a = variantOf(groupOf(snap, "sidebar"), 1, "A");
  snap = store.pickWinner(a.id);
  const file = path.join(root, "projects", projectOf(snap).slug, a.file);
  fs.rmSync(file, { force: true });
  store.scan(true);
  snap = store.snapshot();
  const sidebar = groupOf(snap, "sidebar");
  assert.equal(sidebar.generations[0].mockups.some((m) => m.id === a.id), false);
  assert.equal(sidebar.latestWinnerId, null);
  assert.equal(sidebar.baseMockupId, null);
});

test("missing sidecar removes the mockup from state", (t) => {
  const { root, store } = seedProject(t);
  let snap = store.snapshot();
  const b = variantOf(groupOf(snap, "sidebar"), 1, "B");
  const sidecar = path.join(root, "projects", projectOf(snap).slug, b.file.replace(/\.html$/, ".json"));
  fs.rmSync(sidecar, { force: true });
  store.scan(true);
  snap = store.snapshot();
  assert.equal(groupOf(snap, "sidebar").generations[0].mockups.some((m) => m.id === b.id), false);
});

test("path traversal is rejected", (t) => {
  const { store, project } = seedProject(t);
  assert.equal(store.resolveProjectFile(project.slug, "../../hub.config.json"), null);
  assert.equal(store.resolveProjectFile(project.slug, "groups/../../hub.config.json"), null);
  assert.ok(store.resolveProjectFile(project.slug, "groups/sidebar/gen-001/A.html"));
});

test("legacy migration maps stars to verdicts, keeps winners, backups, and is idempotent", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mockup-hub-legacy-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const app = path.join(root, "myapp");
  const mockups = path.join(app, "mockups");
  fs.mkdirSync(path.join(mockups, "cart", "round-0"), { recursive: true });
  fs.mkdirSync(path.join(mockups, "cart", "round-1"), { recursive: true });
  fs.mkdirSync(path.join(root, "data"), { recursive: true });
  fs.writeFileSync(path.join(mockups, "shared.css"), "body{color:red}");
  for (const [rel, title] of [
    ["cart/round-0/live.html", "live"],
    ["cart/round-1/A.html", "A"],
    ["cart/round-1/B.html", "B"],
  ]) {
    fs.writeFileSync(
      path.join(mockups, rel),
      `<!doctype html><link rel="stylesheet" href="../../shared.css"><h1>${title}</h1>`
    );
    fs.writeFileSync(
      path.join(mockups, rel.replace(/\.html$/, ".json")),
      JSON.stringify({
        page: "cart",
        round: rel.includes("round-0") ? 0 : 1,
        variant: rel.includes("live") ? "live" : path.basename(rel, ".html"),
        title,
        status: rel.includes("live") ? "live" : "candidate",
        goalScores: { speed: 50 },
        aiRationale: "legacy",
      })
    );
  }
  fs.writeFileSync(
    path.join(root, "hub.config.json"),
    JSON.stringify(
      {
        title: "Legacy",
        port: 4321,
        apps: [
          {
            id: "myapp",
            name: "My App",
            root: "myapp",
            mockupsDir: "mockups",
            goals: [{ id: "speed", name: "Speed", weight: 100 }],
            pages: [{ id: "cart", name: "Cart", route: "/cart", version: "v1" }],
          },
          {
            id: "other",
            name: "Other App",
            root: "missing-other",
            mockupsDir: "mockups",
            goals: [{ id: "quality", name: "Quality", weight: 100 }],
            pages: [{ id: "home", name: "Home", route: "/", version: "v1" }],
          },
        ],
      },
      null,
      2
    )
  );
  fs.writeFileSync(
    path.join(root, "data", "state.json"),
    JSON.stringify(
      {
        version: 1,
        seeded: true,
        pages: {
          "myapp/cart": {
            key: "myapp/cart",
            appId: "myapp",
            id: "cart",
            name: "Cart",
            version: "v1",
            currentMockupId: "mk_oldB",
          },
        },
        mockups: {
          mk_oldLive: {
            id: "mk_oldLive",
            appId: "myapp",
            pageId: "cart",
            pageKey: "myapp/cart",
            round: 0,
            variant: "live",
            file: "cart/round-0/live.html",
            status: "live",
            title: "live",
          },
          mk_oldA: {
            id: "mk_oldA",
            appId: "myapp",
            pageId: "cart",
            pageKey: "myapp/cart",
            round: 1,
            variant: "A",
            file: "cart/round-1/A.html",
            status: "candidate",
            title: "A",
          },
          mk_oldB: {
            id: "mk_oldB",
            appId: "myapp",
            pageId: "cart",
            pageKey: "myapp/cart",
            round: 1,
            variant: "B",
            file: "cart/round-1/B.html",
            status: "base",
            title: "B",
          },
        },
        rounds: {
          "myapp/cart#1": {
            key: "myapp/cart#1",
            appId: "myapp",
            pageId: "cart",
            pageKey: "myapp/cart",
            number: 1,
            baseMockupId: "mk_oldB",
          },
        },
        reviews: [
          {
            id: "r1",
            targetType: "mockup",
            targetId: "mk_oldB",
            stars: 4,
            note: "keep totals",
            createdAt: "2026-01-01T00:00:00.000Z",
          },
          {
            id: "r2",
            targetType: "page",
            targetId: "myapp/cart",
            stars: 3,
            note: "clearer summary",
            createdAt: "2026-01-02T00:00:00.000Z",
          },
        ],
        plans: {},
      },
      null,
      2
    )
  );

  const store = createStore(root);
  let snap = store.snapshot();
  const project = projectOf(snap);
  assert.equal(project.id, "myapp");
  const cart = groupOf(snap, "cart");
  assert.equal(cart.generationCount, 2);
  const winner = genOf(cart, 2).mockups.find((m) => m.winner);
  assert.equal(winner.variant, "B");
  assert.equal(winner.verdict, "strong");
  assert.equal(winner.legacyStars, 4);
  assert.equal(winner.messages.length, 2);
  assert.match(winner.messages.map((m) => m.text).join(" "), /keep totals/);
  assert.match(winner.messages.map((m) => m.text).join(" "), /\[imported page review\] 3★/);

  assert.ok(fs.existsSync(path.join(root, "data", "state.legacy.json")));
  assert.ok(fs.existsSync(path.join(root, "hub.config.legacy.json")));
  const reduced = JSON.parse(fs.readFileSync(path.join(root, "hub.config.json"), "utf8"));
  assert.deepEqual(Object.keys(reduced).sort(), ["port", "title"]);

  const sidecar = JSON.parse(
    fs.readFileSync(path.join(root, "projects", "myapp", "groups", "cart", "gen-002", "B.json"), "utf8")
  );
  assert.equal("aiRationale" in sidecar, false);
  assert.equal("goalScores" in sidecar, false);
  assert.equal(sidecar.mode, "fresh");

  const second = createStore(root).snapshot();
  assert.equal(second.counts.projects, 2);
  assert.equal(second.counts.mockups, 3);
});

test("queue mode closes a group, records the final mockup, and lists it in the prompt + MD", (t) => {
  const { root, store, project } = seedProject(t);
  const snap = store.snapshot();
  const a = variantOf(groupOf(snap, "sidebar"), 1, "A");
  const result = store.saveIteration(project.id, {
    kind: "iterate",
    groups: [
      { id: "sidebar", mode: "queue", mockupId: a.id, note: "ship this" },
      { id: "settings-modal", mode: "fresh", note: "" },
    ],
  });
  const sidebar = groupOf(result, "sidebar");
  assert.equal(sidebar.hibernated, true);
  assert.equal(sidebar.queuedForImplementation, true);
  assert.equal(sidebar.implementationMockupId, a.id);
  assert.equal(genOf(sidebar, 1).winnerId, a.id);
  assert.equal(result.json.kind, "iterate");
  assert.deepEqual(result.json.summary.queued.map((g) => g.id), ["sidebar"]);
  assert.equal(result.json.groups.find((g) => g.id === "sidebar").mode, "queue");
  assert.equal(result.json.groups.find((g) => g.id === "sidebar").hasData, false);
  assert.equal(result.json.summary.withData.some((g) => g.id === "sidebar"), false);
  assert.equal(result.projects[0].implementation.length, 1);
  assert.match(result.projects[0].prompt.prompt, /Groups queued for implementation/);
  assert.match(result.projects[0].prompt.prompt, /Sidebar/);
  const md = fs.readFileSync(path.join(root, projectOf(result).mdFile), "utf8");
  assert.match(md, /## Implementation queue/);
  assert.match(md, /Sidebar .* A/);
});

test("queueing every active group produces the implementation prompt", (t) => {
  const { store, project } = seedProject(t);
  const snap = store.snapshot();
  const groups = ["sidebar", "settings-modal", "main-editor"].map((id) => ({
    id,
    mode: "queue",
    mockupId: variantOf(groupOf(snap, id), 1, "A").id,
  }));
  const result = store.saveIteration(project.id, { kind: "iterate", groups });
  assert.equal(result.kind, "implementation");
  assert.equal(result.json.kind, "implementation");
  assert.equal(result.json.implementation.length, 3);
  assert.equal(result.projects[0].prompt.kind, "implementation");
  assert.match(result.projects[0].prompt.prompt, /MOCKUP IMPLEMENTATION/);
  assert.equal(result.projects[0].implementation.length, 3);
  for (const id of ["sidebar", "settings-modal", "main-editor"]) {
    const group = groupOf(result, id);
    assert.equal(group.hibernated, true);
    assert.equal(group.queuedForImplementation, true);
  }
});

test("a queue-only save with remaining active groups returns queuedOnly", (t) => {
  const { store, project } = seedProject(t);
  const snap = store.snapshot();
  const a = variantOf(groupOf(snap, "sidebar"), 1, "A");
  const result = store.saveIteration(project.id, {
    kind: "iterate",
    groups: [{ id: "sidebar", mode: "queue", mockupId: a.id }],
  });
  assert.equal(result.queuedOnly, true);
  assert.equal(result.iteration, null);
  assert.equal(groupOf(result, "sidebar").queuedForImplementation, true);
  assert.equal(groupOf(result, "settings-modal").hibernated, false);
  assert.equal(groupOf(result, "main-editor").hibernated, false);
});

test("unqueue restores the group and removes the implementation decision", (t) => {
  const { store, project } = seedProject(t);
  const snap = store.snapshot();
  const a = variantOf(groupOf(snap, "sidebar"), 1, "A");
  let after = store.queueForImplementation(project.id, "sidebar", a.id);
  assert.equal(groupOf(after, "sidebar").queuedForImplementation, true);
  assert.equal(after.projects[0].implementation.length, 1);
  after = store.unqueueForImplementation(project.id, "sidebar");
  const group = groupOf(after, "sidebar");
  assert.equal(group.queuedForImplementation, false);
  assert.equal(group.hibernated, false);
  assert.equal(group.implementationMockupId, null);
  assert.equal(after.projects[0].implementation.length, 0);
});

test("saveImplementation builds an implementation prompt from the queue", (t) => {
  const { store, project } = seedProject(t);
  const snap = store.snapshot();
  const a = variantOf(groupOf(snap, "sidebar"), 1, "A");
  store.queueForImplementation(project.id, "sidebar", a.id);
  const result = store.saveImplementation(project.id);
  assert.equal(result.kind, "implementation");
  assert.equal(result.projects[0].prompt.kind, "implementation");
  assert.match(result.projects[0].prompt.prompt, /MOCKUP IMPLEMENTATION/);
  assert.match(result.projects[0].prompt.prompt, /Sidebar/);
});

test("project-fresh excludes groups already queued for implementation", (t) => {
  const { store, project } = seedProject(t);
  const snap = store.snapshot();
  const a = variantOf(groupOf(snap, "sidebar"), 1, "A");
  store.queueForImplementation(project.id, "sidebar", a.id);
  const result = store.saveIteration(project.id, { kind: "project-fresh", projectNote: "new direction" });
  assert.equal(result.json.kind, "project-fresh");
  assert.equal(result.json.groups.some((g) => g.id === "sidebar"), false);
  assert.equal(result.json.groups.length, 2);
});

test("queueing a mockup from a past generation is rejected without mutating state", (t) => {
  const { root, store, project } = seedProject(t);
  let snap = store.snapshot();
  addFiles(root, projectOf(snap), "sidebar", 2, "A", "fresh");
  store.scan(true);
  snap = store.snapshot();
  const old = variantOf(groupOf(snap, "sidebar"), 1, "A");
  assert.throws(
    () => store.saveIteration(project.id, { kind: "iterate", groups: [{ id: "sidebar", mode: "queue", mockupId: old.id }] }),
    /latest generation/
  );
  const after = store.snapshot();
  assert.equal(groupOf(after, "sidebar").queuedForImplementation, false);
  assert.equal(groupOf(after, "sidebar").hibernated, false);
});
