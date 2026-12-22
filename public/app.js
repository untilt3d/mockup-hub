(() => {
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
  const IMPLEMENTATION = "__implementation";
  const INDEX = "__projects";

  let state = null;
  let projectId = null;
  let groupId = null;
  let previewId = null;
  let lastSig = "";
  let toastTimer = null;
  let ro = null;
  let hibOpen = false;
  let showHistory = new Set();
  // Collapsed generation sections, keyed "<project>/<group>/<gen index|baseline|revN>".
  let collapsedGens = new Set(JSON.parse(localStorage.getItem("mockuphub.collapsedGens") || "[]"));
  const saveCollapsed = () => localStorage.setItem("mockuphub.collapsedGens", JSON.stringify([...collapsedGens]));
  let sidebarMode = "settings"; // "settings" | "prompt"
  let settingsState = null;
  let view = "group"; // "group" | "implementation" | "index"
  let selected = new Set(); // mockup ids picked for compare / new group
  let compareIds = null; // array of 2–4 mockup ids while the compare view is open
  let annotate = false; // next click/drag on the preview drops a pin
  let pendingPin = null; // pin attached to the next feedback or keep
  let inputMode = "feedback"; // "feedback" | "keep"
  let syncScroll = true;
  // Two-pane compares can stack the mockups ("onion") instead of side by side.
  let compareLayout = localStorage.getItem("mockuphub.compareLayout") === "onion" ? "onion" : "side";
  let onionOpacity = (() => {
    const v = Number(localStorage.getItem("mockuphub.onionOpacity"));
    return Number.isFinite(v) && localStorage.getItem("mockuphub.onionOpacity") !== null ? Math.max(0, Math.min(100, v)) : 50;
  })(); // how much of B (pane 2) shows over A, 0–100
  let indexFilter = new Set(JSON.parse(localStorage.getItem("mockuphub.indexFilter") || '["active","done"]'));

  const esc = (s) =>
    String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  function stateSig(value) {
    if (!value) return "";
    const { now, scan, ...rest } = value;
    return JSON.stringify(rest);
  }

  async function api(path, opts = {}) {
    const res = await fetch(path, {
      ...opts,
      headers: { "Content-Type": "application/json", ...(opts.headers || {}) },
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    return data;
  }

  function toast(msg) {
    const el = $("#toast");
    el.querySelector(".msg").textContent = msg;
    el.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove("show"), 2800);
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      let ok = false;
      try { ok = document.execCommand("copy"); } catch {}
      ta.remove();
      return ok;
    }
  }

  /* ----------------------------------------------------------------- lookup */

  function currentProject() {
    return state?.projects.find((p) => p.id === projectId || p.slug === projectId) || null;
  }

  function currentGroup(project = currentProject()) {
    if (view === "implementation" || groupId === IMPLEMENTATION) return null;
    return project?.groups.find((g) => g.id === groupId) || null;
  }

  function findMockupInProject(project, id) {
    if (!project) return null;
    for (const group of project.groups) {
      if (group.baseline?.id === id) {
        // The current-app baseline lives in a one-mockup pseudo generation 0.
        const generation = { key: `${group.key}#0`, index: 0, mode: "baseline", mockups: [group.baseline] };
        return { project, group, generation, mockup: group.baseline };
      }
      for (const gen of group.generations) {
        const m = gen.mockups.find((x) => x.id === id);
        if (m) return { project, group, generation: gen, mockup: m };
      }
    }
    return null;
  }

  function latestGen(group) {
    return group?.generations?.[group.generations.length - 1] || null;
  }

  function winnerOf(group) {
    const gen = latestGen(group);
    return gen ? gen.mockups.find((m) => m.winner) || null : null;
  }

  // Winner, or the sole mockup of a one-variant latest generation.
  function baseOf(group) {
    const gen = latestGen(group);
    return gen && group.effectiveBaseId ? gen.mockups.find((m) => m.id === group.effectiveBaseId) || null : null;
  }

  function ratedOf(group) {
    const gen = latestGen(group);
    return gen ? gen.mockups.filter((m) => m.verdict != null) : [];
  }

  function allMockupsOf(group) {
    const list = group.generations.flatMap((g) => g.mockups);
    return group.baseline ? [group.baseline, ...list] : list;
  }

  function keepsOf(group) {
    return allMockupsOf(group).flatMap((m) =>
      (m.keeps || []).map((k) => ({ ...k, mockupId: m.id, variant: m.variant, generation: m.generation }))
    );
  }

  function activeGroups(project) {
    return project ? project.groups.filter((g) => !g.hibernated && !g.queuedForImplementation) : [];
  }

  function projectFileUrl(project, rel) {
    let r = String(rel || "").replace(/\\/g, "/").replace(/^\/+/, "");
    const prefix = `projects/${project.slug}/`;
    if (r.startsWith(prefix)) r = r.slice(prefix.length);
    return `/projects/${encodeURIComponent(project.slug)}/${r.split("/").map(encodeURIComponent).join("/")}`;
  }

  const VERDICTS = [
    ["reject", "✕", "Reject (1)"],
    ["maybe", "~", "Maybe (2)"],
    ["strong", "★", "Strong (3)"],
  ];
  const verdictHtml = (id, verdict, size = "") =>
    `<span class="verdict ${size}" data-verdict-for="${esc(id)}" role="group" aria-label="Verdict">${VERDICTS.map(
      ([v, icon, label]) =>
        `<button type="button" data-v="${v}" class="${v} ${verdict === v ? "on" : ""}" title="${label}" aria-label="${label}" aria-pressed="${verdict === v}">${icon}</button>`
    ).join("")}</span>`;
  const verdictWord = (v) => v || "unreviewed";
  const chips = (list, cls, max = 3) => {
    const items = (list || []).filter(Boolean);
    if (!items.length) return "";
    const shown = items.slice(0, max).map((t) => `<span class="chip ${cls}" title="${esc(t)}">${esc(t)}</span>`).join("");
    return `<div class="chiprow">${shown}${items.length > max ? `<span class="chip more">+${items.length - max}</span>` : ""}</div>`;
  };

  /* ------------------------------------------------------------------ route */

  function parseHash() {
    const raw = location.hash.replace(/^#\/?/, "");
    const parts = raw.split("/").filter(Boolean).map((x) => {
      try { return decodeURIComponent(x); } catch { return x; }
    });
    return { projectId: parts[0] || null, groupId: parts[1] || null, mockupId: parts[2] || null };
  }

  function syncHash() {
    if (view === "index") {
      if (location.hash !== "#/" + INDEX) history.replaceState(null, "", "#/" + INDEX);
      return;
    }
    const parts = [];
    if (projectId) parts.push(encodeURIComponent(projectId));
    if (view === "implementation") parts.push(IMPLEMENTATION);
    else if (groupId) parts.push(encodeURIComponent(groupId));
    if (previewId) parts.push(encodeURIComponent(previewId));
    const hash = "#/" + parts.join("/");
    if (location.hash !== hash) history.replaceState(null, "", hash);
    if (projectId) localStorage.setItem("mockuphub.project", projectId);
    if (groupId && groupId !== IMPLEMENTATION) localStorage.setItem("mockuphub.group", groupId);
  }

  function resolveScope() {
    const projects = state?.projects || [];
    if (!projects.length) {
      projectId = null;
      groupId = null;
      previewId = null;
      view = "index";
      return;
    }
    const h = parseHash();
    if (h.projectId === INDEX) {
      view = "index";
      previewId = null;
      if (!projects.some((p) => p.id === projectId)) projectId = null;
      return;
    }
    const previousProjectId = projectId;
    const wantedProject = h.projectId || projectId || localStorage.getItem("mockuphub.project");
    const project =
      projects.find((p) => p.id === wantedProject || p.slug === wantedProject) ||
      projects.find((p) => p.id === projectId) ||
      projects[0];
    projectId = project.id;
    if (previousProjectId && previousProjectId !== projectId) {
      sidebarMode = "settings";
      settingsState = null;
      view = "group";
      previewId = null;
    }

    const active = activeGroups(project);
    if (h.groupId === IMPLEMENTATION || (view === "implementation" && !h.groupId)) {
      view = "implementation";
      groupId = IMPLEMENTATION;
      const wantedMockup = h.mockupId || previewId;
      previewId = wantedMockup && findMockupInProject(project, wantedMockup) ? wantedMockup : null;
      syncHash();
      return;
    }

    if (!active.length && project.implementation?.length) {
      view = "implementation";
      groupId = IMPLEMENTATION;
      const wantedMockup = h.mockupId || previewId;
      previewId = wantedMockup && findMockupInProject(project, wantedMockup) ? wantedMockup : null;
      syncHash();
      return;
    }

    view = "group";
    const wantedGroup = h.groupId || (groupId !== IMPLEMENTATION ? groupId : null) || localStorage.getItem("mockuphub.group");
    const group = active.find((g) => g.id === wantedGroup) || active.find((g) => g.id === groupId) || active[0] || null;
    groupId = group ? group.id : null;
    const wantedMockup = h.mockupId || previewId;
    previewId = wantedMockup && findMockupInProject(project, wantedMockup) ? wantedMockup : null;
    syncHash();
  }

  /* ---------------------------------------------------------------- render */

  function render() {
    if (!state) return;
    $("#portLabel").textContent = state.port || "—";
    const project = currentProject();
    const isIndex = view === "index";
    document.body.classList.toggle("is-index", isIndex);
    $("#projectsBtn").classList.toggle("on", isIndex);
    $("#currentProjectName").textContent = project?.name || "";
    if (isIndex) {
      renderIndex();
      return;
    }
    renderTabs(project);
    if (view === "implementation") renderImplementation(project);
    else renderStage(project, currentGroup(project));
    renderSidebar(project);
    refreshFits();
  }

  function timeAgo(iso) {
    const t = Date.parse(iso || "");
    if (!Number.isFinite(t)) return "—";
    const s = Math.max(0, (Date.now() - t) / 1000);
    if (s < 60) return "just now";
    if (s < 3600) return `${Math.floor(s / 60)}m ago`;
    if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
    if (s < 86400 * 30) return `${Math.floor(s / 86400)}d ago`;
    return new Date(t).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
  }

  function renderIndex() {
    const stage = $("#stage");
    const projects = (state?.projects || [])
      .slice()
      .sort((a, b) => String(b.lastActivityAt || b.createdAt || "").localeCompare(String(a.lastActivityAt || a.createdAt || "")));
    if (!projects.length) {
      stage.innerHTML = `<div class="empty big"><b>No projects yet</b>Create one with the New project button, or run <code>node cli.mjs project create --name "..." --groups "A,B"</code>.</div>`;
      return;
    }
    const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;
    const statusOf = (p) => p.status || "active";
    const counts = { active: 0, done: 0, archived: 0 };
    for (const p of projects) counts[statusOf(p)] = (counts[statusOf(p)] || 0) + 1;
    const shown = projects.filter((p) => indexFilter.has(statusOf(p)));
    const filters = ["active", "done", "archived"]
      .map(
        (st) =>
          `<button type="button" class="fchip ${indexFilter.has(st) ? "on" : ""}" data-index-filter="${st}" aria-pressed="${indexFilter.has(st)}">${st} <span>${counts[st] || 0}</span></button>`
      )
      .join("");
    const cards = shown
      .map((p) => {
        const desc = String(p.initialPrompt || "").trim();
        const st = statusOf(p);
        const toggle =
          st === "archived"
            ? `<button type="button" class="btn sm ghost" data-set-status="${esc(p.id)}" data-status="active">Unarchive</button>`
            : `<button type="button" class="btn sm ghost" data-set-status="${esc(p.id)}" data-status="archived">Archive</button>`;
        const done = st === "active" ? `<button type="button" class="btn sm ghost" data-set-status="${esc(p.id)}" data-status="done">Mark done</button>` : "";
        return `<div role="button" tabindex="0" class="pcard st-${esc(st)} ${p.id === projectId ? "on" : ""}" data-open-project="${esc(p.id)}">
          <div class="pcard-top"><b class="pcard-title">${esc(p.name)}</b><span class="sbadge ${esc(st)}">${esc(st)}</span></div>
          <p class="pcard-desc ${desc ? "" : "none"}">${desc ? esc(desc) : "No description"}</p>
          <div class="pcard-meta">
            <span title="${esc(p.lastActivityAt || "")}">${esc(timeAgo(p.lastActivityAt || p.createdAt))}</span>
            <span>·</span>
            <span>${plural(p.groupCount ?? 0, "group")} · ${plural(p.mockupCount ?? 0, "mockup")}</span>
            ${p.queuedCount ? `<span class="q">${p.queuedCount} queued</span>` : ""}
            ${p.warnings?.length ? `<span class="w" title="${esc(p.warnings.map((w) => w.message).join("\n"))}">⚠ ${p.warnings.length}</span>` : ""}
          </div>
          <div class="pcard-actions">${done}${toggle}</div>
        </div>`;
      })
      .join("");
    stage.innerHTML = `<div class="pindex-head"><h1>Projects</h1><span class="faint">${plural(shown.length, "project")} of ${projects.length} · most recent first</span><div class="fchips">${filters}</div></div><div class="pindex">${cards || `<div class="empty">No projects match these filters.</div>`}</div>`;
  }

  function openIndex() {
    if (view === "index") return;
    previewId = null;
    hidePreview();
    location.hash = "#/" + INDEX;
  }

  function openProject(id) {
    if (id !== projectId) {
      groupId = null;
      sidebarMode = "settings";
      settingsState = null;
    }
    previewId = null;
    view = "group";
    location.hash = "#/" + encodeURIComponent(id);
  }

  function renderTabs(project) {
    const el = $("#groupTabs");
    if (!project) {
      el.innerHTML = "";
      return;
    }
    const active = activeGroups(project);
    const closed = project.groups.filter((g) => g.hibernated && !g.queuedForImplementation);
    const queued = project.implementation?.length || 0;
    el.innerHTML = `
      <div class="tabslist">
        ${active
          .map(
            (g) =>
              `<button class="ptab ${view === "group" && g.id === groupId ? "on" : ""}" data-group="${esc(g.id)}">${esc(g.name)}<span>${g.generationCount}</span><i class="x" data-close-group="${esc(g.id)}" title="Hibernate group">×</i></button>`
          )
          .join("")}
        <button class="ptab add" data-add-group="1">+ Group</button>
        <button class="ptab add" data-merge-groups="1" title="New group built from other groups' winners">⇄ Merge</button>
        <button class="ptab impl ${view === "implementation" ? "on" : ""}" data-implementation="1">Implementation${queued ? `<span>${queued}</span>` : ""}</button>
      </div>
      <div class="hibwrap">
        <button class="btn sm ghost" data-hib-toggle="1">Hibernated${closed.length ? ` (${closed.length})` : ""} ▾</button>
        <div class="hibmenu" ${hibOpen ? "" : "hidden"}>
          ${
            closed.length
              ? closed
                  .map(
                    (g) =>
                      `<button class="hibitem" data-restore-group="${esc(g.id)}"><span class="dot ${g.unread ? "on" : ""}"></span><span>${esc(g.name)}</span><span class="faint">${g.generationCount} gen</span></button>`
                  )
                  .join("")
              : `<div class="hibempty">No hibernated groups</div>`
          }
        </div>
      </div>`;
  }

  function renderStage(project, group) {
    const stage = $("#stage");
    if (!state?.projects?.length) {
      stage.innerHTML = `<div class="empty big"><b>No projects yet</b>Create one with the New project button, or run <code>node cli.mjs project create --name "..." --groups "A,B"</code>.</div>`;
      return;
    }
    if (!project) {
      stage.innerHTML = `<div class="empty big"><b>Project not found</b>Open Projects in the top bar to pick one.</div>`;
      return;
    }
    if (!group) {
      stage.innerHTML = `<div class="empty big"><b>No active groups</b>Restore a hibernated group or open the implementation queue.<br><button class="btn sm" data-implementation="1">Open implementation queue</button></div>`;
      return;
    }

    const key = `${project.id}/${group.id}`;
    const show = showHistory.has(key);

    // Quick-fix generations (one revise variant) fold into a revision stack;
    // only the newest of a run is shown in full.
    const gens = group.generations;
    const isRevision = (gen) => gen.mode === "revise" && gen.mockups.length === 1;
    const blocks = [];
    for (let i = 0; i < gens.length; i++) {
      const gen = gens[i];
      const next = gens[i + 1];
      if (isRevision(gen) && next && isRevision(next) && gen.index !== group.latestGeneration) {
        const last = blocks[blocks.length - 1];
        if (last?.stack) last.stack.push(gen);
        else blocks.push({ stack: [gen] });
        continue;
      }
      blocks.push({ gen });
    }

    const sections = blocks
      .map((block) => (block.stack ? renderRevisionStack(project, group, block.stack) : renderGeneration(project, group, block.gen, show)))
      .join("");

    const hiddenCount = gens.reduce((n, gen) => n + gen.mockups.filter((m) => m.hidden).length, 0);
    const latestMockups = latestGen(group)?.mockups || [];
    const ratedLatest = latestMockups.filter((m) => m.verdict != null).length;
    const groupWinner = winnerOf(group);
    const implicit = !groupWinner && group.implicitBase ? baseOf(group) : null;
    const ratedPct = latestMockups.length ? Math.round((ratedLatest / latestMockups.length) * 100) : 0;
    const warnings = (project.warnings || []).filter((w) => !w.groupId || w.groupId === group.id);
    const olderCollapsed = gens.filter((g) => g.index !== group.latestGeneration).every((g) => collapsedGens.has(genKey(project, group, g.index)));
    stage.innerHTML = `
      <div class="grouphead">
        <div>
          <div class="ttl">
            <h1>${esc(group.name)}</h1>
            <div class="stats">
              <span class="stat"><b>${group.mockupCount}</b>mockups</span>
              <span class="stat"><b>${ratedLatest}</b>reviewed</span>
              <span class="stat ${groupWinner || implicit ? "" : "warn"}"><b>${groupWinner ? esc(groupWinner.variant) : implicit ? esc(implicit.variant) : "—"}</b>${groupWinner ? "winner" : implicit ? "base (only variant)" : "no winner"}</span>
              ${group.fidelity && group.fidelity !== "free" ? `<span class="stat"><b>${esc(group.fidelity)}</b>fidelity</span>` : ""}
              ${
                warnings.length
                  ? `<details class="warnbox"><summary class="stat warn"><b>⚠ ${warnings.length}</b>warning${warnings.length === 1 ? "" : "s"}</summary><ul>${warnings
                      .map((w) => `<li>${esc(w.message)}</li>`)
                      .join("")}</ul></details>`
                  : ""
              }
            </div>
          </div>
          <div class="sub">${esc(project.name)} · ${group.generationCount} gen · latest generation ${group.latestGeneration || "—"}</div>
        </div>
        <div class="head-actions">
          ${hiddenCount ? `<span class="faint">${hiddenCount} hidden</span>` : ""}
          ${gens.length > 1 ? `<button class="btn sm ghost" type="button" data-collapse-all="${olderCollapsed ? "expand" : "collapse"}">${olderCollapsed ? "Expand all" : "Collapse older"}</button>` : ""}
          <button class="switch ${show ? "on" : ""}" type="button" role="switch" aria-checked="${show}" data-history="1"><i></i>Show history</button>
        </div>
        <div class="prog" title="${ratedLatest} of ${latestMockups.length} reviewed in the latest generation"><i style="width:${ratedPct}%"></i></div>
      </div>
      ${group.baseline ? renderBaselineSection(project, group, group.baseline) : ""}
      ${group.seedSourceIds?.length && !gens.length ? renderSeedSources(project, group) : ""}
      ${sections || `<div class="empty big"><b>Waiting for the first generation</b>Copy the prompt on the right into chat.</div>`}
      ${renderSelectionBar()}`;
  }

  function generationDecision(gen) {
    const winner = gen.mockups.find((m) => m.winner) || null;
    if (winner) return `winner ${winner.variant}`;
    if (gen.mode === "fresh") return "fresh";
    if (gen.mockups.some((m) => m.verdict != null)) return "verdicts";
    return "waiting";
  }

  const MODE_LABEL = {
    initial: "initial",
    evolve: "evolve",
    ratings: "from verdicts",
    fresh: "fresh",
    revise: "quick fix",
    combine: "combine keeps",
    sources: "from sources",
  };

  function renderGeneration(project, group, gen, show) {
    const isLatest = gen.index === group.latestGeneration;
    const base = gen.baseMockupId ? findMockupInProject(project, gen.baseMockupId) : null;
    const sources = (gen.sourceMockupIds || []).map((id) => findMockupInProject(project, id)).filter(Boolean);
    const visible = gen.mockups.filter((m) => show || !m.hidden);
    const hidden = gen.mockups.filter((m) => m.hidden).length;
    const sourceLabel = gen.mode === "combine" ? "Keeps taken from" : gen.mode === "sources" ? "Built from sources" : "Built from reviews of";
    const key = genKey(project, group, gen.index);
    const collapsed = collapsedGens.has(key);
    return `<section class="gen ${isLatest ? "latest" : ""} ${collapsed ? "collapsed" : ""}">
      <div class="genhead" data-collapse="${esc(key)}">
        ${chevron(collapsed)}
        <span class="gennum">Generation ${gen.index}</span>
        <span class="badge mode">${esc(MODE_LABEL[gen.mode] || gen.mode)}</span>
        <span class="badge decision">${esc(generationDecision(gen))}</span>
        <span class="faint">iteration ${gen.iteration}</span>
        ${hidden && !show ? `<button class="linkish" data-history="1">${hidden} hidden · show history</button>` : ""}
        ${collapsed ? genSummary(gen.mockups) : ""}
        ${isLatest ? `<span class="chip latest">latest</span>` : ""}
      </div>
      <div class="genbody">
      ${base ? renderBase(base, gen.mode === "revise" ? "fix of" : "base") : ""}
      ${sources.length ? renderSources(group, sources, sourceLabel) : ""}
      <div class="mgrid">${visible.map((m) => renderCard(project, group, gen, m, isLatest)).join("")}</div>
      ${!visible.length ? `<div class="empty">${isLatest ? "Waiting for the agent. Generate the prompt in the panel on the right." : "No mockups in this generation."}</div>` : ""}
      </div>
    </section>`;
  }

  function genKey(project, group, part) {
    return `${project.id}/${group.id}/${part}`;
  }

  function chevron(collapsed) {
    return `<button class="genchev" type="button" aria-expanded="${!collapsed}" aria-label="${collapsed ? "Expand" : "Collapse"}" title="${collapsed ? "Expand" : "Collapse"}"><svg viewBox="0 0 10 10" width="9" height="9" aria-hidden="true"><path d="M3 2l3.5 3L3 8" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg></button>`;
  }

  // Shown in a collapsed header: each variant as a pill tinted by its verdict.
  function genSummary(mockups) {
    if (!mockups.length) return "";
    return `<span class="gensum">${mockups
      .map(
        (m) =>
          `<span class="vpill ${esc(m.verdict || "")} ${m.winner ? "win" : ""}" title="${esc(m.variant)} · ${esc(m.winner ? "winner" : verdictWord(m.verdict))}">${esc(m.variant)}</span>`
      )
      .join("")}</span>`;
  }

  const VERDICT_ORDER = ["strong", "maybe", null, "reject"];
  const VERDICT_GROUP = { strong: "Strong", maybe: "Maybe", null: "Not reviewed", reject: "Rejected" };

  // Sources a generation was built from, as a compact grid grouped by verdict.
  // The generation/group is named once in the header when they all share it.
  function renderSources(group, hits, label) {
    const gens = new Set(hits.map((h) => `${h.group.id}#${h.generation?.index ?? ""}`));
    const shared = gens.size === 1 ? hits[0] : null;
    const where = shared
      ? `${shared.group.id !== group.id ? esc(shared.group.name) + " · " : ""}${shared.generation ? "generation " + shared.generation.index : ""}`
      : "several generations";
    const buckets = VERDICT_ORDER.map((v) => ({ v, items: hits.filter((h) => (h.mockup.verdict ?? null) === v) })).filter((b) => b.items.length);
    return `<div class="srcblock">
      <div class="srchead"><span class="srclabel">${esc(label)}</span> <span class="faint">${where} · ${hits.length} variant${hits.length === 1 ? "" : "s"}</span></div>
      ${buckets
        .map(
          (b) => `<div class="srcrow ${esc(b.v || "none")}">
            <div class="srcverdict vword ${esc(b.v || "")}">${VERDICT_GROUP[b.v]}<span>${b.items.length}</span></div>
            <div class="srcgrid">${b.items
              .map((h) => {
                const m = h.mockup;
                const tag = shared ? "" : `<span class="tag">${h.group.id !== group.id ? esc(h.group.name) + " · " : ""}gen ${h.generation?.index ?? "?"}</span>`;
                const text = m.notes || m.title || "";
                return `<div class="srccard" role="button" tabindex="0" data-open="${esc(m.id)}" title="${esc(text)}">
                  <b>${esc(m.variant)}</b>
                  <div class="srctext">${tag}${esc(text)}</div>
                </div>`;
              })
              .join("")}</div>
          </div>`
        )
        .join("")}
    </div>`;
  }

  function renderRevisionStack(project, group, stack) {
    const chain = stack.map((gen) => gen.mockups[0]);
    const first = stack[0];
    const base = first.baseMockupId ? findMockupInProject(project, first.baseMockupId)?.mockup : null;
    const names = [base?.variant, ...chain.map((m) => m.variant)].filter(Boolean);
    const key = genKey(project, group, `rev${stack[0].index}`);
    const collapsed = collapsedGens.has(key);
    return `<section class="gen revstack ${collapsed ? "collapsed" : ""}">
      <div class="genhead" data-collapse="${esc(key)}">
        ${chevron(collapsed)}
        <span class="gennum">Generations ${stack[0].index}–${stack[stack.length - 1].index}</span>
        <span class="badge mode">quick fixes</span>
        <span class="faint">${esc(names.join(" → "))}</span>
      </div>
      <div class="revlist genbody">${chain
        .map(
          (m, i) => `<div class="basecard" role="button" tabindex="0" data-open="${esc(m.id)}">
            <span class="tag">gen ${stack[i].index}</span>
            <b>${esc(m.variant)}</b>
            <span class="faint">${esc(m.notes || m.title || "")}</span>
            ${m.changes?.length ? `<span class="faint">· ${esc(m.changes.join("; "))}</span>` : ""}
          </div>`
        )
        .join("")}</div>
    </section>`;
  }

  function renderBaselineSection(project, group, m) {
    const key = genKey(project, group, "baseline");
    const collapsed = collapsedGens.has(key);
    return `<section class="gen baseline-sec ${collapsed ? "collapsed" : ""}">
      <div class="genhead" data-collapse="${esc(key)}">
        ${chevron(collapsed)}
        <span class="gennum">Current app</span>
        <span class="badge mode">baseline</span>
        <span class="faint">replica of today's UI · reference only, not pickable</span>
      </div>
      <div class="mgrid baseline-grid genbody">
        <article class="mcard baseline" data-mockup="${esc(m.id)}">
          <div class="mframe" data-fit data-open="${esc(m.id)}"><iframe src="${esc(m.url)}" loading="lazy" title="${esc(m.title)}"></iframe><span class="bigv">now</span><span class="openhint">Open preview</span></div>
          <div class="mcardbody">
            <div class="mfoot"><span class="mv">Current app</span><span class="fb">${m.feedbackCount} msg</span></div>
            ${m.notes ? `<div class="mnotes">${esc(m.notes)}</div>` : ""}
          </div>
        </article>
      </div>
    </section>`;
  }

  function renderSeedSources(project, group) {
    const hits = group.seedSourceIds.map((id) => findMockupInProject(project, id)).filter(Boolean);
    return `<section class="gen">
      <div class="genhead"><span class="gennum">Sources for this group</span><span class="badge mode">from sources</span><span class="faint">used by the first iteration</span></div>
      <div class="sources">${hits.map((h) => renderBase(h, h.group.name)).join("")}</div>
    </section>`;
  }

  function renderBase(hit, label) {
    const m = hit.mockup;
    return `<div class="basecard" role="button" tabindex="0" data-open="${esc(m.id)}">
      <span class="tag">${esc(label)}${hit.generation ? " · gen " + hit.generation.index : ""}</span>
      <b>${esc(m.variant)}</b>
      ${m.baseline ? "" : `<span class="vword ${esc(m.verdict || "")}">${esc(verdictWord(m.verdict))}</span>`}
      <span class="faint">${esc(m.notes || m.title || "")}</span>
    </div>`;
  }

  function renderCard(project, group, gen, m, isLatest) {
    const sel = selected.has(m.id);
    return `<article class="mcard ${m.winner ? "winner" : ""} ${m.hidden ? "ishidden" : ""} ${sel ? "selected" : ""} ${m.verdict ? "v-" + esc(m.verdict) : ""}" data-mockup="${esc(m.id)}">
      <div class="mframe" data-fit data-open="${esc(m.id)}"><iframe src="${esc(m.url)}" loading="lazy" title="${esc(m.title)}"></iframe><span class="bigv">${esc(m.variant)}</span><span class="openhint">Open preview</span>
        <label class="selbox" title="Select for compare or a new group (C in preview)"><input type="checkbox" data-select="${esc(m.id)}" ${sel ? "checked" : ""} aria-label="Select ${esc(m.variant)}"></label>
        <div class="tstrip">${verdictHtml(m.id, m.verdict, "sm")}</div></div>
      <div class="mcardbody">
        <div class="mfoot">
          <span class="mv">${esc(m.variant)}</span>
          ${m.winner ? `<span class="badge win">winner</span>` : ""}
          ${m.hidden ? `<span class="badge">hidden</span>` : ""}
          ${m.keeps?.length ? `<span class="badge keep" title="${esc(m.keeps.map((k) => k.label).join("\n"))}">${m.keeps.length} keep</span>` : ""}
          <span class="fb">${m.feedbackCount} msg</span>
        </div>
        ${m.notes ? `<div class="mnotes">${esc(m.notes)}</div>` : ""}
        ${chips(m.changes, "change")}
        <div class="cardactions">
          <button class="btn sm" data-open="${esc(m.id)}">Open preview</button>
          ${
            isLatest
              ? m.winner
                ? `<button class="btn sm" data-unpick="${esc(m.id)}" title="Undo this pick and unhide the other variants">Unpick</button>`
                : `<button class="btn sm primary" data-pick="${esc(m.id)}">Pick this</button>`
              : ""
          }
        </div>
      </div>
    </article>`;
  }

  function renderSelectionBar() {
    if (!selected.size) return "";
    const n = selected.size;
    return `<div class="selbar" role="toolbar" aria-label="Selected mockups">
      <b>${n} selected</b>
      <button class="btn sm primary" data-compare-selected="1" ${n >= 2 && n <= 4 ? "" : "disabled"} title="Side by side, synced scroll (2–4)">Compare</button>
      <button class="btn sm" data-fork-selected="1" title="Start a new group from these mockups">New group from selected…</button>
      <button class="btn sm ghost" data-clear-selected="1">Clear</button>
    </div>`;
  }

  function renderImplementation(project) {
    const stage = $("#stage");
    if (!project) {
      stage.innerHTML = `<div class="empty big"><b>Project not found</b>Open Projects in the top bar to pick one.</div>`;
      return;
    }
    const queue = project.implementation || [];
    stage.innerHTML = `
      <div class="grouphead">
        <div>
          <h1>Implementation queue<span class="phase-label">${queue.length} group${queue.length === 1 ? "" : "s"}</span></h1>
          <div class="sub">${esc(project.name)} · final versions to implement</div>
        </div>
        <div class="head-actions">
          <button class="btn sm primary" data-impl-prompt="1" ${queue.length ? "" : "disabled"}>Generate implementation prompt</button>
        </div>
      </div>
      ${
        queue.length
          ? `<div class="impl-grid">${queue.map((item) => renderImplementationCard(item)).join("")}</div>`
          : `<div class="empty big"><b>No groups queued yet</b>Open the settings panel, choose <b>Queue for implementation</b> for a group, then generate the implementation prompt.</div>`
      }`;
  }

  function renderImplementationCard(item) {
    return `<article class="mcard implcard" data-mockup="${esc(item.mockupId)}">
      <div class="mframe" data-fit data-open="${esc(item.mockupId)}"><iframe src="${esc(item.url)}" loading="lazy" title="${esc(item.title)}"></iframe><span class="openhint">Open preview</span></div>
      <div class="mcardbody">
        <div class="mfoot">
          <span class="mv">${esc(item.groupName)}</span>
          <span class="badge win">queued</span>
          <span class="fb">${esc(verdictWord(item.verdict))}</span>
        </div>
        <div class="mnotes">${esc(item.variant)} · ${esc(item.title || "")}</div>
        ${item.notes ? `<div class="mnotes faint">${esc(item.notes)}</div>` : ""}
        <div class="cardactions">
          <button class="btn sm" data-open="${esc(item.mockupId)}">Open preview</button>
          <button class="btn sm ghost" data-unqueue="${esc(item.groupId)}">Reopen group</button>
        </div>
      </div>
    </article>`;
  }

  /* ---------------------------------------------------------------- sidebar */

  function renderSidebar(project) {
    const kicker = $("#sideKicker");
    const mode = $("#promptMode");
    const toggle = $("#sideToggle");
    const settingsView = $("#settingsView");
    const promptView = $("#promptView");

    if (!project) {
      kicker.textContent = "Iteration settings";
      mode.textContent = "—";
      toggle.hidden = true;
      settingsView.hidden = false;
      promptView.hidden = true;
      $("#settingsBody").innerHTML = `<div class="empty">Create or select a project to plan mockups.</div>`;
      $("#settingsHint").textContent = "";
      $("#generatePromptBtn").disabled = true;
      $("#viewPromptBtn").hidden = true;
      return;
    }

    const prompt = project.prompt;
    const onPrompt = sidebarMode === "prompt" && !!prompt;
    $("#stepPlan").classList.toggle("on", !onPrompt);
    $("#stepPlan").classList.toggle("done", onPrompt);
    $("#stepPrompt").classList.toggle("on", onPrompt);
    if (onPrompt) {
      kicker.textContent = prompt.kind === "implementation" ? "Implementation prompt" : "Next iteration prompt";
      mode.textContent =
        prompt.kind === "implementation"
          ? `Implementation ${prompt.iteration}`
          : `${prompt.kind === "project-fresh" ? "Project fresh" : prompt.kind === "initial" ? "Initial" : "Iteration"} ${prompt.iteration}`;
      toggle.hidden = false;
      settingsView.hidden = true;
      promptView.hidden = false;
      $("#promptText").textContent = prompt.prompt || "";
      $("#copyPrompt").disabled = !prompt.prompt;
      $("#openJson").disabled = !prompt.file;
      $("#openMd").disabled = !prompt.mdFile;
      const s = prompt.summary || {};
      const bits = [];
      if (s.withData?.length) bits.push(`${s.withData.length} with data`);
      if (s.withoutData?.length) bits.push(`${s.withoutData.length} without`);
      if (s.queued?.length) bits.push(`${s.queued.length} queued`);
      const draft = prompt.replaceable
        ? `<div class="draftnote">Not picked up yet. Saving the plan again updates iteration ${prompt.iteration} instead of creating a new one.</div>`
        : "";
      $("#promptStatus").innerHTML = `${draft}<span>${prompt.updatedAt ? "saved " + esc(String(prompt.updatedAt).replace("T", " ").slice(0, 16)) : ""}</span><span>${bits.join(" · ") || "—"}</span>`;
      return;
    }

    sidebarMode = "settings";
    kicker.textContent = "Iteration settings";
    mode.textContent = "Plan the next generation";
    toggle.hidden = true;
    settingsView.hidden = false;
    promptView.hidden = true;
    $("#viewPromptBtn").hidden = !prompt;
    ensureSettingsState(project);
    renderSettings(project);
  }

  const COUNT_OPTIONS = [1, 2, 3, 4, 5, 8, 10];
  const BUDGETS = [
    ["free", "Any amount of change"],
    ["1-element", "1 element per variant"],
    ["1-2", "1–2 changes per variant"],
    ["3-5", "3–5 changes per variant"],
    ["restyle", "Layout locked, restyle only"],
  ];
  const FIDELITIES = [
    ["free", "Free (no constraint)"],
    ["keep-function", "Keep every function"],
    ["keep-layout", "Keep the layout"],
  ];

  function defaultModeFor(group) {
    if (!group.generations.length && group.seedSourceIds?.length) return "sources";
    if (baseOf(group)) return "evolve";
    if (ratedOf(group).length) return "ratings";
    return "fresh";
  }

  function ensureSettingsState(project) {
    if (!settingsState || settingsState.projectId !== project.id) {
      settingsState = {
        projectId: project.id,
        branch: null,
        choices: {},
        projectNote: "",
        freshCount: 4,
        freshBudget: "free",
      };
    }
    const active = activeGroups(project);
    const ids = new Set(active.map((g) => g.id));
    for (const id of Object.keys(settingsState.choices)) {
      if (!ids.has(id)) delete settingsState.choices[id];
    }
    for (const group of active) {
      const latest = latestGen(group);
      const base = baseOf(group);
      const rated = ratedOf(group);
      const defaultMockup = base?.id || rated[0]?.id || latest?.mockups[0]?.id || null;
      let choice = settingsState.choices[group.id];
      if (!choice) {
        const mode = defaultModeFor(group);
        choice = settingsState.choices[group.id] = {
          on: true,
          mode,
          note: "",
          queueMockupId: defaultMockup,
          queueTouched: false,
          variantCount: mode === "revise" ? 1 : 4,
          countTouched: false,
          changeBudget: "free",
          keepIds: null, // null = every keep in the group
          sourceIds: null, // null = the group's seed sources
          referenceGroupIds: [],
          requestBaseline: false,
        };
      }
      // Follow the picked winner unless the human chose a different mockup in the dropdown.
      if (!choice.queueTouched || !latest?.mockups.some((m) => m.id === choice.queueMockupId)) {
        choice.queueMockupId = defaultMockup;
        choice.queueTouched = false;
      }
    }
  }

  function modeOption({ id, value, label, sub, checked, disabled }) {
    return `<label class="modeopt ${disabled ? "disabled" : ""}">
      <input type="radio" name="mode-${esc(id)}" data-set-mode="${esc(id)}" value="${esc(value)}" ${checked ? "checked" : ""} ${disabled ? "disabled" : ""}>
      <span><b>${esc(label)}</b><small>${esc(sub)}</small></span>
    </label>`;
  }

  function renderRules(project) {
    const rules = project.rules || [];
    const groups = project.groups || [];
    const nameOf = (id) => groups.find((g) => g.id === id)?.name || id;
    return `<div class="rulesbox">
      <div class="rhead"><b>Rules</b><span class="faint">sent with every prompt</span></div>
      ${
        rules.length
          ? `<ul class="rlist">${rules
              .map(
                (r) =>
                  `<li><span class="rtext">${esc(r.text)}</span>${r.groupId ? `<span class="rscope">${esc(nameOf(r.groupId))}</span>` : `<span class="rscope all">all</span>`}<button type="button" class="linkish" data-rule-del="${esc(r.id)}" aria-label="Remove rule">remove</button></li>`
              )
              .join("")}</ul>`
          : `<div class="faint rempty">No rules yet. Add standing constraints like “No gradients”.</div>`
      }
      <form class="ruleform" data-rule-form="1">
        <input name="text" placeholder="Add a rule…" autocomplete="off" aria-label="Rule text">
        <select name="scope" aria-label="Rule scope">
          <option value="">All groups</option>
          ${groups.map((g) => `<option value="${esc(g.id)}">${esc(g.name)}</option>`).join("")}
        </select>
        <button class="btn sm" type="submit">Add</button>
      </form>
    </div>`;
  }

  function renderSettings(project) {
    const body = $("#settingsBody");
    const active = activeGroups(project);
    const queued = project.implementation?.length || 0;
    const queuedNote = queued
      ? `<div class="queued-note"><span>${queued} group${queued === 1 ? "" : "s"} queued for implementation.</span><button class="linkish" data-implementation="1">View queue →</button></div>`
      : "";
    const rules = renderRules(project);

    if (!active.length) {
      body.innerHTML = `${rules}<div class="empty">${
        queued
          ? "All active groups are queued for implementation."
          : "No active groups. Restore one from the Hibernated menu."
      }${queued ? `<br><button class="btn sm primary" data-impl-prompt="1">Generate implementation prompt</button>` : ""}</div>`;
      $("#settingsHint").textContent = queued ? "Generate the implementation prompt when the queue is complete." : "";
      $("#generatePromptBtn").disabled = true;
      return;
    }

    if (!settingsState.branch) {
      body.innerHTML = `${queuedNote}${rules}<div class="ask">
        <h3>Iterate on any of the current groups?</h3>
        <p class="faint">Yes: choose groups and modes. No: a project-level fresh prompt for every current group.</p>
        <div class="askbtns">
          <button class="btn primary" data-settings-branch="yes">Yes, iterate</button>
          <button class="btn" data-settings-branch="no">No, start over</button>
        </div>
      </div>`;
      updateSettingsHint(project);
      return;
    }

    if (settingsState.branch === "no") {
      body.innerHTML = `${queuedNote}${rules}<div class="freshbranch">
        <button class="linkish" data-settings-reset="1">← Change</button>
        <h3>Project-level fresh prompt</h3>
        <p class="faint">Every current group gets a fresh generation. The note can add or redefine groups. To skip a group, hibernate or queue it first.</p>
        <label>Project note<textarea id="settingsProjectNote" placeholder="Explore bolder directions; add a group for the command palette.">${esc(settingsState.projectNote)}</textarea></label>
        <div class="planrow">
          ${countSelect("fresh", settingsState.freshCount)}
          ${budgetSelect("fresh", settingsState.freshBudget)}
        </div>
      </div>`;
      updateSettingsHint(project);
      return;
    }

    body.innerHTML = `${queuedNote}${rules}<div class="branchbar"><button class="linkish" data-settings-reset="1">← Change</button><span class="faint">Choose groups and a mode for each</span></div>${active
      .map((group) => renderSettingsGroup(project, group, settingsState.choices[group.id]))
      .join("")}`;
    updateSettingsHint(project);
  }

  function countSelect(id, value) {
    return `<label class="mini">Variants<select data-set-count="${esc(id)}">${COUNT_OPTIONS.map(
      (n) => `<option value="${n}" ${Number(value) === n ? "selected" : ""}>${n}</option>`
    ).join("")}</select></label>`;
  }

  function budgetSelect(id, value) {
    return `<label class="mini grow">Change scope<select data-set-budget="${esc(id)}">${BUDGETS.map(
      ([v, label]) => `<option value="${v}" ${value === v ? "selected" : ""}>${esc(label)}</option>`
    ).join("")}</select></label>`;
  }

  function sourceIdsFor(group, choice) {
    return (choice.sourceIds && choice.sourceIds.length ? choice.sourceIds : group.seedSourceIds) || [];
  }

  function referenceCandidates(project, group) {
    return project.groups.filter((g) => g.id !== group.id && (g.implementationMockupId || g.effectiveBaseId));
  }

  function renderSettingsGroup(project, group, choice) {
    const latest = latestGen(group);
    const base = baseOf(group);
    const rated = ratedOf(group);
    const keeps = keepsOf(group);
    const sources = sourceIdsFor(group, choice);
    const mockups = latest?.mockups || [];
    const queueSelected = choice.queueMockupId;
    const baseSub = base ? `base ${base.variant}${base.winner ? "" : " (only variant)"}` : "needs a picked winner";
    const refs = referenceCandidates(project, group);
    const status = base ? `base ${base.variant}` : rated.length ? `${rated.length} reviewed` : group.generationCount ? "no data" : "new group";
    const isGen = choice.mode !== "queue";
    let detail = "";
    if (choice.mode === "queue") {
      detail = `<select class="queueselect" data-queue-mockup="${esc(group.id)}">${mockups
        .map(
          (m) =>
            `<option value="${esc(m.id)}" ${m.id === queueSelected ? "selected" : ""}>${esc(m.variant)}${m.winner ? " (winner)" : ""}${m.hidden ? " (hidden)" : ""} · ${esc(verdictWord(m.verdict))}</option>`
        )
        .join("")}</select>`;
    } else if (choice.mode === "combine") {
      const wanted = choice.keepIds ? new Set(choice.keepIds) : null;
      detail = `<div class="pickbox"><div class="pickhead">Keeps to combine</div>${keeps
        .map(
          (k) =>
            `<label class="pickrow"><input type="checkbox" data-set-keep="${esc(group.id)}" value="${esc(k.id)}" ${!wanted || wanted.has(k.id) ? "checked" : ""}><span><b>${esc(k.variant)}</b> · gen ${k.generation} · ${esc(k.label)}</span></label>`
        )
        .join("")}</div>`;
    } else if (choice.mode === "sources") {
      detail = `<div class="pickbox"><div class="pickhead">Source mockups <button type="button" class="linkish" data-use-selected="${esc(group.id)}" ${selected.size ? "" : "disabled"}>use selected cards (${selected.size})</button></div>${
        sources.length
          ? sources
              .map((id) => {
                const hit = findMockupInProject(project, id);
                return hit
                  ? `<div class="pickrow"><span><b>${esc(hit.group.name)}</b> · gen ${hit.generation?.index ?? "?"} · ${esc(hit.mockup.variant)}</span></div>`
                  : "";
              })
              .join("")
          : `<div class="faint pickrow">Select cards with their checkbox (any group), then “use selected cards”.</div>`
      }</div>`;
    }
    const planRow = isGen
      ? `<div class="planrow">
          ${countSelect(group.id, choice.variantCount)}
          ${budgetSelect(group.id, choice.changeBudget)}
          <label class="mini">Fidelity<select data-set-fidelity="${esc(group.id)}" title="Saved for this group">${FIDELITIES.map(
            ([v, label]) => `<option value="${v}" ${(group.fidelity || "free") === v ? "selected" : ""}>${esc(label)}</option>`
          ).join("")}</select></label>
        </div>
        ${
          refs.length
            ? `<details class="refbox" ${choice.referenceGroupIds.length ? "open" : ""}><summary>Reference other groups${choice.referenceGroupIds.length ? ` (${choice.referenceGroupIds.length})` : ""}</summary>${refs
                .map(
                  (g) =>
                    `<label class="pickrow"><input type="checkbox" data-set-ref="${esc(group.id)}" value="${esc(g.id)}" ${choice.referenceGroupIds.includes(g.id) ? "checked" : ""}><span>${esc(g.name)}</span></label>`
                )
                .join("")}</details>`
            : ""
        }
        ${
          project.app?.path
            ? `<label class="pickrow baseline-req"><input type="checkbox" data-set-baseline="${esc(group.id)}" ${choice.requestBaseline ? "checked" : ""}><span>${group.baseline ? "Refresh" : "Capture"} the current-app baseline first</span></label>`
            : ""
        }`
      : "";
    const placeholder =
      choice.mode === "revise"
        ? "What exactly should the quick fix change?"
        : choice.mode === "combine"
          ? "How should the kept features fit together?"
          : "What should change in this section?";
    return `<div class="gchoice ${choice.on ? "on" : ""}">
      <label class="gcheck"><input type="checkbox" data-set-group="${esc(group.id)}" ${choice.on ? "checked" : ""}><b>${esc(group.name)}</b>
        <span class="faint">${group.generationCount} gen · ${esc(status)}</span></label>
      ${
        choice.on
          ? `<div class="modes">
              ${modeOption({ id: group.id, value: "evolve", label: "Evolve from base", sub: baseSub, checked: choice.mode === "evolve", disabled: !base })}
              ${modeOption({ id: group.id, value: "revise", label: "Quick fix", sub: base ? `1 variant · fix ${base.variant}` : "needs a base", checked: choice.mode === "revise", disabled: !base })}
              ${modeOption({
                id: group.id,
                value: "ratings",
                label: "Iterate from verdicts",
                sub: rated.length ? rated.map((m) => m.variant + " " + m.verdict).join(", ") : "needs a verdict",
                checked: choice.mode === "ratings",
                disabled: !rated.length,
              })}
              ${modeOption({ id: group.id, value: "combine", label: "Combine keeps", sub: keeps.length ? `${keeps.length} keep${keeps.length === 1 ? "" : "s"}` : "needs a keep (K)", checked: choice.mode === "combine", disabled: !keeps.length })}
              ${modeOption({ id: group.id, value: "sources", label: "From sources", sub: sources.length ? `${sources.length} mockup${sources.length === 1 ? "" : "s"}` : "pick any mockups", checked: choice.mode === "sources", disabled: false })}
              ${modeOption({ id: group.id, value: "fresh", label: "Fresh prompt", sub: "no base", checked: choice.mode === "fresh", disabled: false })}
              ${modeOption({
                id: group.id,
                value: "queue",
                label: "Queue for implementation",
                sub: mockups.length ? "close group · final version" : "needs mockups",
                checked: choice.mode === "queue",
                disabled: !mockups.length,
              })}
            </div>
            ${detail}
            ${planRow}
            <textarea data-set-note="${esc(group.id)}" placeholder="${esc(placeholder)}">${esc(choice.note)}</textarea>`
          : `<div class="skipnote faint">Skipped. This group gets no new generation.</div>`
      }
    </div>`;
  }

  function selectedSettings(project) {
    const active = activeGroups(project);
    const selectedGroups = active.filter((g) => settingsState?.choices?.[g.id]?.on);
    return { active, selected: selectedGroups };
  }

  function settingsError(project) {
    if (!settingsState?.branch) return "Choose Yes or No.";
    if (settingsState.branch === "no") return "";
    const { active, selected: chosen } = selectedSettings(project);
    if (!active.length) return "";
    if (!chosen.length) return "Select at least one group.";
    for (const group of chosen) {
      const choice = settingsState.choices[group.id];
      if ((choice.mode === "evolve" || choice.mode === "revise") && !baseOf(group)) return `"${group.name}" needs a picked winner.`;
      if (choice.mode === "revise" && !choice.note.trim()) return `"${group.name}": say what the quick fix should change.`;
      if (choice.mode === "ratings" && !ratedOf(group).length) return `"${group.name}" needs a verdict for this mode.`;
      if (choice.mode === "combine") {
        const keeps = keepsOf(group);
        const n = choice.keepIds ? keeps.filter((k) => choice.keepIds.includes(k.id)).length : keeps.length;
        if (!n) return `"${group.name}": choose at least one keep.`;
      }
      if (choice.mode === "sources" && !sourceIdsFor(group, choice).length) return `"${group.name}": choose source mockups.`;
      if (choice.mode === "queue") {
        const latest = latestGen(group);
        if (!latest?.mockups.some((m) => m.id === choice.queueMockupId)) {
          return `Choose a mockup to queue for "${group.name}".`;
        }
      }
    }
    return "";
  }

  function settingsInfo(project) {
    if (!settingsState) return "";
    if (settingsState.branch === "no") return "Every active group gets a fresh generation from the project note.";
    if (settingsState.branch !== "yes") return "";
    const { active, selected: chosen } = selectedSettings(project);
    if (!chosen.length) return "";
    const queueCount = chosen.filter((g) => settingsState.choices[g.id].mode === "queue").length;
    const genCount = chosen.length - queueCount;
    if (queueCount && !genCount) {
      return chosen.length === active.length
        ? "All active groups will be queued, and Generate prompt will create the implementation prompt."
        : "Queuing closes a group. To get an iteration prompt, give at least one other group a generation mode.";
    }
    if (queueCount && genCount) {
      return `${queueCount} group${queueCount === 1 ? "" : "s"} will be queued; ${genCount} will generate a new generation.`;
    }
    const prompt = project.prompt;
    if (prompt?.replaceable) return `Ready. Iteration ${prompt.iteration} hasn't been picked up yet, so this updates it.`;
    return "Ready. Generate prompt saves a new iteration.";
  }

  function updateSettingsHint(project) {
    const hint = $("#settingsHint");
    const btn = $("#generatePromptBtn");
    if (!hint || !btn) return;
    const err = settingsError(project);
    hint.textContent = err || settingsInfo(project);
    hint.classList.toggle("bad", Boolean(err) && Boolean(settingsState?.branch));
    const { selected: chosen } = selectedSettings(project);
    const can =
      !err &&
      Boolean(settingsState?.branch) &&
      (settingsState.branch === "no" || chosen.length > 0);
    btn.disabled = !can;
  }

  function settingsPayload(project) {
    if (settingsState.branch === "no") {
      return {
        kind: "project-fresh",
        projectNote: settingsState.projectNote || "",
        variantCount: Number(settingsState.freshCount) || 4,
        changeBudget: settingsState.freshBudget || "free",
      };
    }
    const { selected: chosen } = selectedSettings(project);
    return {
      kind: "iterate",
      groups: chosen.map((group) => {
        const choice = settingsState.choices[group.id];
        const out = {
          id: group.id,
          mode: choice.mode,
          note: choice.note || "",
          mockupId: choice.mode === "queue" ? choice.queueMockupId : undefined,
        };
        if (choice.mode !== "queue") {
          out.variantCount = Number(choice.variantCount) || 4;
          out.changeBudget = choice.changeBudget || "free";
          if (choice.referenceGroupIds.length) out.referenceGroupIds = choice.referenceGroupIds.slice();
          if (choice.requestBaseline) out.requestBaseline = true;
        }
        if (choice.mode === "combine" && choice.keepIds) out.keepIds = choice.keepIds.slice();
        if (choice.mode === "sources") out.sourceIds = sourceIdsFor(group, choice).slice();
        return out;
      }),
    };
  }

  /* ------------------------------------------------------------------ fits */

  function sizeFit(el) {
    const w = el.clientWidth;
    const f = el.querySelector("iframe");
    if (!w || !f) return;
    const s = w / 1440;
    f.style.transform = `scale(${s})`;
    el.style.height = Math.round(900 * s) + "px";
  }

  function refreshFits() {
    if (!ro) ro = new ResizeObserver((entries) => entries.forEach((e) => sizeFit(e.target)));
    ro.disconnect();
    $$("[data-fit]").forEach((el) => {
      ro.observe(el);
      sizeFit(el);
    });
  }

  const DESKTOP_VIEWPORT = { w: 1440, h: 900 };
  const MOBILE_VIEWPORT = { w: 390, h: 844 };
  let mobileMode = localStorage.getItem("mockuphub.mobile") === "1";

  function liveFrames() {
    return $$(".pframe", $("#previewStage")).filter((f) => !f.classList.contains("outgoing"));
  }

  function fitPreview() {
    const stage = $("#previewStage");
    if (!stage) return;
    const w = stage.clientWidth;
    const h = stage.clientHeight;
    if (!w || !h) return;
    const vp = mobileMode ? MOBILE_VIEWPORT : DESKTOP_VIEWPORT;
    stage.classList.toggle("mobile", mobileMode);
    stage.classList.toggle("compare", Boolean(compareIds));
    stage.classList.toggle("onion", onionOn());
    const place = (frame, s, left, top) => {
      const iframe = frame.querySelector("iframe");
      frame._scale = s;
      frame.style.width = Math.round(vp.w * s) + "px";
      frame.style.height = Math.round(vp.h * s) + "px";
      frame.style.left = Math.round(left) + "px";
      frame.style.top = Math.round(top) + "px";
      if (iframe) {
        iframe.style.width = vp.w + "px";
        iframe.style.height = vp.h + "px";
        iframe.style.transform = `scale(${s})`;
      }
      if (frame._head) {
        frame._head.style.left = Math.round(left) + "px";
        frame._head.style.top = Math.round(top - 30) + "px";
        frame._head.style.width = Math.round(vp.w * s) + "px";
      }
      renderPins(frame);
    };
    if (compareIds && onionOn()) {
      // Both panes in the same spot at the same scale so pixels line up.
      const pad = mobileMode ? 24 : 12;
      let s = Math.min((w - pad * 2) / vp.w, (h - pad * 2) / vp.h);
      if (mobileMode) s = Math.min(s, 1);
      for (const frame of liveFrames()) place(frame, s, (w - vp.w * s) / 2, (h - vp.h * s) / 2);
      applyOnion();
      return;
    }
    if (compareIds) {
      applyOnion();
      const frames = liveFrames();
      const n = frames.length || 1;
      const cols = n === 4 ? 2 : n;
      const rows = n === 4 ? 2 : 1;
      const gap = 12;
      const headH = 30;
      const cellW = (w - gap * (cols + 1)) / cols;
      const cellH = (h - gap * (rows + 1)) / rows;
      frames.forEach((frame, i) => {
        const col = i % cols;
        const row = Math.floor(i / cols);
        let s = Math.min(cellW / vp.w, (cellH - headH) / vp.h);
        if (mobileMode) s = Math.min(s, 1);
        const left = gap + col * (cellW + gap) + (cellW - vp.w * s) / 2;
        const top = gap + row * (cellH + gap) + headH + (cellH - headH - vp.h * s) / 2;
        place(frame, s, left, top);
      });
      return;
    }
    const pad = mobileMode ? 24 : 0;
    let s = Math.min((w - pad * 2) / vp.w, (h - pad * 2) / vp.h);
    if (mobileMode) s = Math.min(s, 1); // never upscale a phone viewport
    for (const frame of $$(".pframe", stage)) place(frame, s, (w - vp.w * s) / 2, (h - vp.h * s) / 2);
  }

  function syncMobileToggle() {
    const btn = $("#mobileToggle");
    if (!btn) return;
    btn.classList.toggle("on", mobileMode);
    btn.setAttribute("aria-pressed", String(mobileMode));
    btn.title = mobileMode ? "Switch back to the desktop viewport (M)" : "Switch to mobile viewport (M)";
  }

  function toggleMobile() {
    mobileMode = !mobileMode;
    localStorage.setItem("mockuphub.mobile", mobileMode ? "1" : "0");
    syncMobileToggle();
    fitPreview();
  }

  /* ------------------------------------------------------------ onion skin */

  function onionOn() {
    return Boolean(compareIds && compareIds.length === 2 && compareLayout === "onion");
  }

  // The pane you mostly see is on top, takes the clicks, shows its pins and
  // gets verdicts and feedback. Below 50 % that is A, from 50 % on it is B.
  function onionTop() {
    return onionOpacity >= 50 ? 1 : 0;
  }

  function applyOnion() {
    const on = onionOn();
    const top = onionTop();
    const o = onionOpacity / 100;
    liveFrames().forEach((frame, i) => {
      const isTop = on && i === top;
      frame.classList.toggle("onion-top", isTop);
      frame.classList.toggle("onion-under", on && !isTop);
      const iframe = frame.querySelector("iframe");
      if (iframe) iframe.style.opacity = isTop ? String(top === 1 ? o : 1 - o) : "";
    });
  }

  function syncOnionFocus() {
    if (!onionOn()) return;
    const id = compareIds[onionTop()];
    if (!id || id === previewId) return;
    previewId = id;
    pendingPin = null;
    if (annotate) setAnnotate(true);
    updatePreviewChrome();
  }

  // commit=false while dragging the slider (no re-render, keeps the drag alive).
  function setOnionOpacity(value, commit) {
    onionOpacity = Math.max(0, Math.min(100, Math.round(Number(value) || 0)));
    localStorage.setItem("mockuphub.onionOpacity", String(onionOpacity));
    applyOnion();
    const label = $("#onionVal");
    if (label) label.textContent = `B ${onionOpacity}%`;
    const range = $("[data-onion]");
    if (range && Number(range.value) !== onionOpacity) range.value = String(onionOpacity);
    if (commit) syncOnionFocus();
  }

  function blinkOnion() {
    if (!onionOn()) return;
    setOnionOpacity(onionTop() === 1 ? 0 : 100, true);
    updatePreviewChrome();
  }

  function setCompareLayout(layout) {
    compareLayout = layout === "onion" ? "onion" : "side";
    localStorage.setItem("mockuphub.compareLayout", compareLayout);
    fitPreview();
    syncOnionFocus();
    updatePreviewChrome();
  }

  function swapCompare() {
    if (!compareIds || compareIds.length !== 2) return;
    compareIds = compareIds.slice().reverse();
    // Keep showing the same mockup after the swap.
    onionOpacity = 100 - onionOpacity;
    localStorage.setItem("mockuphub.onionOpacity", String(onionOpacity));
    renderPreview(true);
  }

  function paneLabel(project, id) {
    const hit = findMockupInProject(project, id);
    if (!hit) return "?";
    if (hit.mockup.baseline) return "current app";
    return `${hit.mockup.variant} · gen ${hit.generation?.index ?? 0}`;
  }

  // Older generation first, so A is "before" and B is "after".
  function oldestFirst(project, ids) {
    const gen = (id) => findMockupInProject(project, id)?.generation?.index ?? 0;
    return ids.slice().sort((a, b) => gen(a) - gen(b));
  }

  // Every other mockup of this group, newest generation first, baseline last.
  function compareWithPicker(group, mockup) {
    const sections = [];
    const gens = group.generations.slice().sort((a, b) => b.index - a.index);
    for (const gen of gens) {
      const opts = gen.mockups
        .filter((m) => m.id !== mockup.id)
        .sort((a, b) => String(a.variant).localeCompare(String(b.variant)))
        .map(
          (m) =>
            `<option value="${esc(m.id)}">${esc(m.variant)}${m.winner ? " · picked" : ""}${m.hidden ? " · hidden" : ""} · ${esc(verdictWord(m.verdict))}</option>`
        );
      if (opts.length) {
        sections.push(`<optgroup label="Generation ${gen.index}${gen.index === group.latestGeneration ? " (latest)" : ""}">${opts.join("")}</optgroup>`);
      }
    }
    if (group.baseline && group.baseline.id !== mockup.id) {
      sections.push(`<optgroup label="Baseline"><option value="${esc(group.baseline.id)}">Current app</option></optgroup>`);
    }
    if (!sections.length) return "";
    return `<select class="comparewith" data-compare-with="${esc(mockup.id)}" aria-label="Compare with another mockup from any generation" title="Compare with another mockup from any generation"><option value="">Compare with…</option>${sections.join("")}</select>`;
  }

  function compareControls(project) {
    const parts = [];
    if (compareIds.length === 2) {
      const onion = onionOn();
      parts.push(
        `<span class="layoutseg" role="group" aria-label="Compare layout"><button type="button" data-compare-layout="side" class="${onion ? "" : "on"}" aria-pressed="${!onion}">Side by side</button><button type="button" data-compare-layout="onion" class="${onion ? "on" : ""}" aria-pressed="${onion}" title="Stack the two mockups and fade between them (O)">Onion skin</button></span>`
      );
    }
    if (onionOn()) {
      parts.push(`<span class="onionctl">
        <button type="button" class="linkish ${onionTop() === 0 ? "on" : ""}" data-focus-pane="0" title="Show only A (Shift+1)"><b>A</b> ${esc(paneLabel(project, compareIds[0]))}</button>
        <input type="range" min="0" max="100" step="1" value="${onionOpacity}" data-onion="1" aria-label="Fade from A to B">
        <button type="button" class="linkish ${onionTop() === 1 ? "on" : ""}" data-focus-pane="1" title="Show only B (Shift+2)"><b>B</b> ${esc(paneLabel(project, compareIds[1]))}</button>
        <span class="onionval" id="onionVal">B ${onionOpacity}%</span>
        <button type="button" class="btn sm" data-onion-blink="1" title="Flip between A and B (B)">Blink</button>
        <button type="button" class="btn sm ghost" data-onion-swap="1" title="Swap A and B">Swap</button>
      </span>`);
    } else {
      parts.push(
        `<label class="pickrow synctoggle"><input type="checkbox" data-sync-scroll="1" ${syncScroll ? "checked" : ""}><span>Sync scroll</span></label>`
      );
    }
    return parts.join("");
  }

  // Its own section above the mockup (top right), so it never scrolls away.
  function renderCompareBar(project, group, mockup, parent) {
    const bar = $("#compareBar");
    if (!bar) return;
    let body;
    if (compareIds) body = compareControls(project);
    else {
      const toParent = parent
        ? `<button type="button" class="btn sm ghost" data-compare-base="${esc(mockup.id)}" title="Side by side with ${esc(parent.mockup.variant)}">Compare to ${esc(parent.mockup.variant)}</button>`
        : "";
      const picker = compareWithPicker(group, mockup);
      body = toParent + picker || `<span class="faint">No other mockups in this group yet</span>`;
    }
    bar.innerHTML = `<span class="cmpk">Compare</span>${body}`;
  }

  function frameWindow(frame) {
    try {
      return frame.querySelector("iframe")?.contentWindow || null;
    } catch {
      return null;
    }
  }

  // Keep compare panes scrolled to the same relative position.
  let syncingScroll = false;
  function onFrameScroll(frame) {
    renderPins(frame);
    if (!compareIds || syncingScroll) return;
    const onion = onionOn();
    if (!onion && !syncScroll) return;
    const win = frameWindow(frame);
    if (!win) return;
    const doc = win.document.documentElement;
    const ratio = win.scrollY / Math.max(1, doc.scrollHeight - win.innerHeight);
    syncingScroll = true;
    for (const other of liveFrames()) {
      if (other === frame) continue;
      const ow = frameWindow(other);
      if (!ow) continue;
      // Stacked panes must stay pixel-aligned; side by side keeps relative position.
      if (onion) ow.scrollTo(win.scrollX, win.scrollY);
      else {
        const od = ow.document.documentElement;
        ow.scrollTo(ow.scrollX, ratio * Math.max(0, od.scrollHeight - ow.innerHeight));
      }
    }
    requestAnimationFrame(() => (syncingScroll = false));
  }

  function makeFrame(mockup) {
    const frame = document.createElement("div");
    frame.className = "pframe incoming";
    frame.dataset.mockupId = mockup.id;
    const iframe = document.createElement("iframe");
    iframe.src = mockup.url;
    iframe.title = mockup.title || mockup.variant;
    frame.appendChild(iframe);
    const layer = document.createElement("div");
    layer.className = "pinlayer";
    frame.appendChild(layer);
    iframe.addEventListener("load", () => {
      const win = frameWindow(frame);
      if (win) win.addEventListener("scroll", () => onFrameScroll(frame), { passive: true });
      renderPins(frame);
      if (annotate && frame.dataset.mockupId === previewId) attachCatcher(frame);
    });
    return frame;
  }

  function mountPreviewFrame(mockup) {
    const stage = $("#previewStage");
    const previous = $$(".pframe", stage);
    $$(".panehead", stage).forEach((h) => h.remove());
    const frame = makeFrame(mockup);
    stage.appendChild(frame);
    fitPreview();

    let revealed = false;
    const reveal = () => {
      if (revealed) return;
      revealed = true;
      frame.classList.remove("incoming");
      for (const old of previous) {
        old.classList.add("outgoing");
        setTimeout(() => old.remove(), 220);
      }
    };
    frame.querySelector("iframe").addEventListener("load", reveal, { once: true });
    setTimeout(reveal, 1400);
  }

  function mountCompareFrames(project) {
    const stage = $("#previewStage");
    stage.innerHTML = "";
    compareIds.forEach((id, i) => {
      const hit = findMockupInProject(project, id);
      if (!hit) return;
      const frame = makeFrame(hit.mockup);
      frame.classList.remove("incoming");
      const head = document.createElement("div");
      head.className = "panehead";
      head.dataset.pane = String(i);
      frame._head = head;
      stage.appendChild(head);
      stage.appendChild(frame);
    });
    renderPaneHeads(project);
    fitPreview();
  }

  function renderPaneHeads(project) {
    if (!compareIds) return;
    for (const head of $$(".panehead", $("#previewStage"))) {
      const id = compareIds[Number(head.dataset.pane)];
      const hit = findMockupInProject(project, id);
      if (!hit) continue;
      const m = hit.mockup;
      const isLatest = hit.generation && hit.generation.index === hit.group.latestGeneration;
      head.classList.toggle("on", id === previewId);
      head.innerHTML = `<button type="button" class="panefocus" data-focus-pane="${head.dataset.pane}" title="Focus this pane (Shift+${Number(head.dataset.pane) + 1})"><b>${esc(m.variant)}</b> <span class="faint">${esc(hit.group.name)} · gen ${hit.generation?.index ?? 0}</span></button>
        ${m.baseline ? `<span class="badge">current app</span>` : verdictHtml(m.id, m.verdict, "sm")}
        ${!m.baseline && isLatest ? `<button type="button" class="btn sm ${m.winner ? "on" : ""}" data-${m.winner ? "unpick" : "pick"}="${esc(m.id)}">${m.winner ? "Picked" : "Pick"}</button>` : ""}`;
    }
  }

  /* ------------------------------------------------------------------ pins */

  function pinsOf(mockup) {
    const vp = mobileMode ? "mobile" : "desktop";
    const out = [];
    let n = 0;
    (mockup.messages || []).forEach((msg, i) => {
      if (!msg.pin) return;
      n++;
      if ((msg.pin.viewport || "desktop") === vp) out.push({ pin: msg.pin, label: String(n), ref: `m${i}`, title: msg.text });
    });
    (mockup.keeps || []).forEach((k) => {
      if (k.pin && (k.pin.viewport || "desktop") === vp) out.push({ pin: k.pin, label: "K", ref: `k${k.id}`, title: "Keep: " + k.label, keep: true });
    });
    if (pendingPin && mockup.id === previewId && pendingPin.viewport === vp) {
      out.push({ pin: pendingPin, label: "+", ref: "pending", title: "Attached to your next message", pending: true });
    }
    return out;
  }

  function renderPins(frame) {
    const layer = frame?.querySelector(".pinlayer");
    if (!layer) return;
    const hit = findMockupInProject(currentProject(), frame.dataset.mockupId);
    if (!hit) {
      layer.innerHTML = "";
      return;
    }
    const s = frame._scale || 1;
    const win = frameWindow(frame);
    const sx = win ? win.scrollX : 0;
    const sy = win ? win.scrollY : 0;
    layer.innerHTML = pinsOf(hit.mockup)
      .map(({ pin, label, ref, title, keep, pending }) => {
        const left = (pin.x - sx) * s;
        const top = (pin.y - sy) * s;
        const cls = `${keep ? "keep" : ""} ${pending ? "pending" : ""}`;
        const rect =
          pin.w && pin.h
            ? `<div class="pinrect ${cls}" data-pin-ref="${esc(ref)}" style="left:${left}px;top:${top}px;width:${pin.w * s}px;height:${pin.h * s}px"></div>`
            : "";
        return `${rect}<div class="pin ${cls}" data-pin-ref="${esc(ref)}" title="${esc(title)}" style="left:${left}px;top:${top}px">${esc(label)}</div>`;
      })
      .join("");
  }

  function refreshPins() {
    for (const frame of liveFrames()) renderPins(frame);
  }

  function cssPath(el) {
    const parts = [];
    while (el && el.nodeType === 1 && parts.length < 4) {
      if (el.id) {
        parts.unshift("#" + (window.CSS?.escape ? CSS.escape(el.id) : el.id));
        break;
      }
      let part = el.tagName.toLowerCase();
      if (part === "html" || part === "body") {
        parts.unshift(part);
        break;
      }
      const parent = el.parentElement;
      if (parent) {
        const same = [...parent.children].filter((c) => c.tagName === el.tagName);
        if (same.length > 1) part += `:nth-of-type(${same.indexOf(el) + 1})`;
      }
      parts.unshift(part);
      el = parent;
    }
    return parts.join(" > ");
  }

  function focusedFrame() {
    return liveFrames().find((f) => f.dataset.mockupId === previewId) || null;
  }

  function attachCatcher(frame) {
    if (!frame || frame.querySelector(".pincatch")) return;
    const catcher = document.createElement("div");
    catcher.className = "pincatch";
    catcher.title = "Click to pin a spot, drag to pin a region (Esc to cancel)";
    const box = document.createElement("div");
    box.className = "pinrect pending drawing";
    box.hidden = true;
    catcher.appendChild(box);
    let start = null;
    const local = (e) => {
      const r = catcher.getBoundingClientRect();
      return { x: Math.max(0, Math.min(r.width, e.clientX - r.left)), y: Math.max(0, Math.min(r.height, e.clientY - r.top)) };
    };
    catcher.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      start = local(e);
      catcher.setPointerCapture(e.pointerId);
    });
    catcher.addEventListener("pointermove", (e) => {
      if (!start) return;
      const p = local(e);
      box.hidden = false;
      box.style.left = Math.min(start.x, p.x) + "px";
      box.style.top = Math.min(start.y, p.y) + "px";
      box.style.width = Math.abs(p.x - start.x) + "px";
      box.style.height = Math.abs(p.y - start.y) + "px";
    });
    catcher.addEventListener("pointerup", (e) => {
      if (!start) return;
      const end = local(e);
      const a = start;
      start = null;
      box.hidden = true;
      dropPin(frame, a, end);
    });
    frame.appendChild(catcher);
  }

  function detachCatchers() {
    $$(".pincatch").forEach((c) => c.remove());
  }

  function dropPin(frame, a, b) {
    const s = frame._scale || 1;
    const win = frameWindow(frame);
    const sx = win ? win.scrollX : 0;
    const sy = win ? win.scrollY : 0;
    const region = Math.abs(b.x - a.x) > 6 && Math.abs(b.y - a.y) > 6;
    const x0 = Math.min(a.x, b.x) / s;
    const y0 = Math.min(a.y, b.y) / s;
    const pin = { x: Math.round(sx + x0), y: Math.round(sy + y0), viewport: mobileMode ? "mobile" : "desktop" };
    if (region) {
      pin.w = Math.round(Math.abs(b.x - a.x) / s);
      pin.h = Math.round(Math.abs(b.y - a.y) / s);
    }
    try {
      const doc = win?.document;
      const cx = region ? x0 + pin.w / 2 : x0;
      const cy = region ? y0 + pin.h / 2 : y0;
      const el = doc?.elementFromPoint(cx, cy);
      if (el) {
        pin.selector = cssPath(el);
        pin.snippet = String(el.innerText || el.textContent || "").replace(/\s+/g, " ").trim().slice(0, 80);
      }
    } catch {}
    pendingPin = pin;
    setAnnotate(false);
    updatePreviewChrome();
    $("#chatInput").focus();
    toast(region ? "Region pinned. Type your feedback or keep." : "Spot pinned. Type your feedback or keep.");
  }

  function setAnnotate(on) {
    annotate = Boolean(on);
    $("#annotateBtn")?.classList.toggle("on", annotate);
    $("#previewStage")?.classList.toggle("annotating", annotate);
    detachCatchers();
    if (annotate) attachCatcher(focusedFrame());
  }

  function setInputMode(mode) {
    inputMode = mode === "keep" ? "keep" : "feedback";
    const input = $("#chatInput");
    input.placeholder =
      inputMode === "keep"
        ? "What should be kept from this mockup? (e.g. the filter button placement)"
        : "Feedback on this mockup (added to the log)";
    $("#keepBtn")?.classList.toggle("on", inputMode === "keep");
    $("#chatSend").textContent = inputMode === "keep" ? "Keep" : "Send";
    $("#chatForm").classList.toggle("keepmode", inputMode === "keep");
  }

  /* -------------------------------------------------------------- snapshot */

  function applySnapshot(snap, opts = {}) {
    state = snap;
    lastSig = stateSig(snap);
    resolveScope();
    render();
    if (previewId) {
      if (opts.reloadPreview === false) updatePreviewChrome();
      else renderPreview(true);
    } else {
      hidePreview();
    }
  }

  async function load(force = false) {
    const next = await api("/api/state");
    const sig = stateSig(next);
    if (!force && sig === lastSig) return;
    state = next;
    lastSig = sig;
    resolveScope();
    render();
    if (previewId) renderPreview(true);
    else hidePreview();
  }

  /* --------------------------------------------------------------- preview */

  function previewContext() {
    if (!previewId) return null;
    const project = currentProject();
    const hit = findMockupInProject(project, previewId);
    if (!hit) return null;
    const gen = hit.generation;
    const group = hit.group;
    if (compareIds) {
      const list = compareIds.map((id) => findMockupInProject(project, id)?.mockup).filter(Boolean);
      return { ...hit, gen, group, project, list, index: list.findIndex((m) => m.id === previewId) };
    }
    const key = `${project.id}/${group.id}`;
    let list = gen.mockups.filter((m) => !m.hidden || m.id === previewId);
    if (showHistory.has(key)) list = gen.mockups.slice();
    if (!list.some((m) => m.id === previewId)) list = gen.mockups.slice();
    list = list.slice().sort((a, b) => String(a.variant).localeCompare(String(b.variant)));
    const index = list.findIndex((m) => m.id === previewId);
    return { ...hit, gen, group, project, list, index };
  }

  function renderPreview(reloadFrame) {
    const ctx = previewContext();
    if (!ctx) {
      hidePreview();
      return;
    }
    $("#preview").hidden = false;
    if (reloadFrame) {
      if (compareIds) mountCompareFrames(ctx.project);
      else mountPreviewFrame(ctx.mockup);
    }
    updatePreviewChrome();
    syncHash();
  }

  function updatePreviewChrome() {
    const ctx = previewContext();
    if (!ctx) return;
    const { mockup, gen, list, index, group, project } = ctx;
    const baseline = Boolean(mockup.baseline);
    $("#previewCounter").textContent = compareIds
      ? `pane ${index + 1}/${list.length}`
      : list.length
        ? `${index + 1} / ${list.length}`
        : "0 / 0";
    $("#previewTitle").textContent = `${group.name} · ${baseline ? "current app" : mockup.variant}`;
    $("#previewSub").textContent = baseline
      ? `${project.name} · baseline (reference only) · ${mockup.title || ""}`
      : `${project.name} · generation ${gen.index} · ${mockup.title || ""}`;
    $("#previewVerdict").innerHTML = baseline ? `<span class="badge">reference</span>` : verdictHtml(mockup.id, mockup.verdict, "lg");

    const notesEl = $("#previewNotes");
    const parent = mockup.parentId ? findMockupInProject(project, mockup.parentId) : null;
    const parts = [];
    parts.push(mockup.notes ? `<span class="ntext">${esc(mockup.notes)}</span>` : `<span class="ntext empty">No description for this variant.</span>`);
    if (mockup.changes?.length) {
      parts.push(`<div class="nchanges"><b>Changes</b><ul>${mockup.changes.map((c) => `<li>${esc(c)}</li>`).join("")}</ul></div>`);
    }
    if (mockup.keeps?.length) {
      parts.push(
        `<div class="nkeeps"><b>Keep</b>${mockup.keeps
          .map(
            (k) =>
              `<span class="chip keep" data-pin-ref="k${esc(k.id)}">${k.pin ? "📍 " : ""}${esc(k.label)}<button type="button" data-keep-del="${esc(mockup.id)}|${esc(k.id)}" aria-label="Remove keep" title="Remove keep">×</button></span>`
          )
          .join("")}</div>`
      );
    }
    notesEl.innerHTML = parts.join("");
    renderCompareBar(project, group, mockup, parent);
    notesEl.classList.toggle("empty", false);

    const pick = $("#previewPick");
    pick.disabled = baseline || view === "implementation" || mockup.generation !== group.latestGeneration;
    pick.textContent = mockup.winner ? "Unpick" : "Pick this";
    $("#selectBtn").classList.toggle("on", selected.has(mockup.id));
    $("#selectBtn").textContent = selected.has(mockup.id) ? `Selected (${selected.size})` : "Select";
    $("#selectBtn").disabled = baseline;
    $("#prevBtn").disabled = Boolean(compareIds) || index <= 0;
    $("#nextBtn").disabled = Boolean(compareIds) || index >= list.length - 1;

    let pinNo = 0;
    $("#chatLog").innerHTML = mockup.messages.length
      ? mockup.messages
          .map((m, i) => {
            const pinLabel = m.pin ? `<span class="pinno" title="${esc(m.pin.selector || "")}">${++pinNo}</span>` : "";
            return `<div class="msgline" ${m.pin ? `data-pin-ref="m${i}"` : ""}><span class="msgtime">${esc(String(m.createdAt || "").replace("T", " ").slice(0, 16))}</span>${pinLabel}<span class="msgtext">${esc(m.text)}</span>
              <span class="msgacts"><button type="button" class="linkish" data-promote="${i}" data-scope="all" title="Make this a rule for every group">→ rule</button><button type="button" class="linkish" data-promote="${i}" data-scope="group" title="Make this a rule for ${esc(group.name)} only">→ ${esc(group.name)} rule</button></span></div>`;
          })
          .join("")
      : `<div class="chatempty">No feedback yet. Press A to pin a spot first. New messages are added to the log and never replace older ones.</div>`;
    const log = $("#chatLog");
    if (log) log.scrollTop = log.scrollHeight;

    const chip = $("#pinChip");
    chip.hidden = !pendingPin;
    if (pendingPin) {
      chip.innerHTML = `📍 ${pendingPin.w ? "region" : "spot"}${pendingPin.snippet ? ` · ${esc(pendingPin.snippet.slice(0, 24))}` : ""}<button type="button" data-clear-pin="1" aria-label="Remove pin" title="Remove pin">×</button>`;
    }
    renderPaneHeads(project);
    refreshPins();
  }

  function hidePreview() {
    $("#preview").hidden = true;
    $("#previewStage").innerHTML = "";
    if (annotate) setAnnotate(false);
  }

  function openPreview(id) {
    const project = currentProject();
    const hit = findMockupInProject(project, id);
    if (!hit) return;
    compareIds = null;
    pendingPin = null;
    previewId = id;
    renderPreview(true);
  }

  function openCompare(ids) {
    const project = currentProject();
    const valid = [...new Set(ids)].filter((id) => findMockupInProject(project, id)).slice(0, 4);
    if (valid.length < 2) {
      toast("Select 2–4 mockups to compare");
      return;
    }
    compareIds = valid;
    pendingPin = null;
    previewId = onionOn() ? valid[onionTop()] : valid[0];
    renderPreview(true);
  }

  function focusPane(i) {
    if (!compareIds || !compareIds[i]) return;
    if (onionOn()) setOnionOpacity(i === 1 ? 100 : 0, false);
    previewId = compareIds[i];
    pendingPin = null;
    if (annotate) setAnnotate(true);
    updatePreviewChrome();
  }

  function closePreview() {
    previewId = null;
    compareIds = null;
    pendingPin = null;
    setInputMode("feedback");
    hidePreview();
    syncHash();
    render();
  }

  function stepPreview(delta) {
    if (compareIds) return;
    const ctx = previewContext();
    if (!ctx) return;
    const next = ctx.list[ctx.index + delta];
    if (!next) return;
    previewId = next.id;
    pendingPin = null;
    renderPreview(true);
  }

  function toggleSelected(id) {
    if (!id) return;
    if (selected.has(id)) selected.delete(id);
    else selected.add(id);
  }

  /* --------------------------------------------------------------- actions */

  // POST/DELETE that returns a snapshot; the preview frame is kept.
  async function mutate(path, body, okMsg, method = "POST") {
    try {
      const snap = await api(path, { method, body: body === undefined ? "{}" : JSON.stringify(body) });
      applySnapshot(snap, { reloadPreview: false });
      if (okMsg) toast(okMsg);
      return snap;
    } catch (e) {
      toast(e.message);
      return null;
    }
  }

  function setVerdict(id, verdict) {
    return mutate(`/api/mockups/${encodeURIComponent(id)}/verdict`, { verdict }, verdict ? `Marked ${verdict}` : "Verdict cleared");
  }

  // Pressing the current verdict again clears it.
  function toggleVerdict(id, verdict) {
    const hit = findMockupInProject(currentProject(), id);
    if (!hit || hit.mockup.baseline) return;
    return setVerdict(id, hit.mockup.verdict === verdict ? null : verdict);
  }

  async function pickWinner(id) {
    try {
      const snap = await api(`/api/mockups/${encodeURIComponent(id)}/pick`, { method: "POST", body: "{}" });
      applySnapshot(snap, { reloadPreview: false });
      toast("Winner picked. The other variants are hidden.");
    } catch (e) {
      toast(e.message);
    }
  }

  async function unpickWinner(id) {
    try {
      const snap = await api(`/api/mockups/${encodeURIComponent(id)}/unpick`, { method: "POST", body: "{}" });
      applySnapshot(snap, { reloadPreview: false });
      toast("Pick undone. All variants are visible again.");
    } catch (e) {
      toast(e.message);
    }
  }

  function togglePick(id) {
    const hit = findMockupInProject(currentProject(), id);
    return hit && hit.mockup && hit.mockup.winner ? unpickWinner(id) : pickWinner(id);
  }

  async function sendFeedback(text) {
    if (!previewId || !text.trim()) return;
    const keep = inputMode === "keep";
    const path = `/api/mockups/${encodeURIComponent(previewId)}/${keep ? "keep" : "feedback"}`;
    const body = keep ? { label: text, pin: pendingPin } : { text, pin: pendingPin };
    const snap = await mutate(path, body, keep ? "Keep saved. Use “Combine keeps” in the plan." : "");
    if (!snap) return;
    pendingPin = null;
    $("#chatInput").value = "";
    if (keep) setInputMode("feedback");
    updatePreviewChrome();
    $("#chatInput").focus();
  }

  function removeKeep(mockupIdValue, keepId) {
    return mutate(`/api/mockups/${encodeURIComponent(mockupIdValue)}/keep/${encodeURIComponent(keepId)}`, undefined, "Keep removed", "DELETE");
  }

  function addRule(text, scopeGroupId) {
    const project = currentProject();
    if (!project || !String(text || "").trim()) return null;
    return mutate(
      `/api/projects/${encodeURIComponent(project.id)}/rules`,
      { text, groupId: scopeGroupId || null },
      scopeGroupId ? "Rule added for this group" : "Rule added for every group"
    );
  }

  function removeRule(ruleId) {
    const project = currentProject();
    if (!project) return null;
    return mutate(`/api/projects/${encodeURIComponent(project.id)}/rules/${encodeURIComponent(ruleId)}`, undefined, "Rule removed", "DELETE");
  }

  function setProjectStatus(id, status) {
    return mutate(`/api/projects/${encodeURIComponent(id)}`, { status }, `Project marked ${status}`, "PATCH");
  }

  function setFidelity(gid, fidelity) {
    const project = currentProject();
    if (!project) return null;
    return mutate(
      `/api/projects/${encodeURIComponent(project.id)}/groups/${encodeURIComponent(gid)}/fidelity`,
      { fidelity },
      `Fidelity: ${fidelity}`
    );
  }

  async function createGroupFrom(sourceMockupIds, suggestion = "") {
    const project = currentProject();
    if (!project) return;
    const name = window.prompt("Name for the new group", suggestion);
    if (!name || !name.trim()) return;
    const before = new Set(project.groups.map((g) => g.id));
    try {
      const snap = await api(`/api/projects/${encodeURIComponent(project.id)}/groups`, {
        method: "POST",
        body: JSON.stringify({ name: name.trim(), sourceMockupIds }),
      });
      const created = snap.projects.find((p) => p.id === project.id)?.groups.find((g) => !before.has(g.id));
      selected = new Set();
      compareIds = null;
      previewId = null;
      hidePreview();
      if (created) {
        view = "group";
        groupId = created.id;
        if (settingsState) delete settingsState.choices[created.id];
      }
      syncHash();
      applySnapshot(snap);
      toast(`Created ${name.trim()} from ${sourceMockupIds.length} mockup(s). Its plan defaults to “From sources”.`);
    } catch (e) {
      toast(e.message);
    }
  }

  function openMergeDialog() {
    const project = currentProject();
    if (!project) return;
    const candidates = project.groups.filter((g) => g.implementationMockupId || g.effectiveBaseId);
    if (candidates.length < 2) {
      toast("Merging needs at least two groups with a winner or queued mockup");
      return;
    }
    $("#mergeList").innerHTML = candidates
      .map((g) => {
        const id = g.implementationMockupId || g.effectiveBaseId;
        const m = findMockupInProject(project, id)?.mockup;
        return `<label class="pickrow"><input type="checkbox" value="${esc(id)}" checked><span><b>${esc(g.name)}</b> · ${esc(m?.variant || "?")}${g.implementationMockupId ? " (queued)" : g.implicitBase ? " (only variant)" : " (winner)"}</span></label>`;
      })
      .join("");
    $("#mergeName").value = "";
    $("#mergeHint").textContent = "";
    $("#mergeModal").hidden = false;
    $("#mergeName").focus();
  }

  async function submitMerge() {
    const project = currentProject();
    if (!project) return;
    const ids = $$("#mergeList input:checked").map((i) => i.value);
    const name = $("#mergeName").value.trim();
    if (ids.length < 2) return void ($("#mergeHint").textContent = "Tick at least two groups.");
    if (!name) return void ($("#mergeHint").textContent = "Name the new group.");
    const before = new Set(project.groups.map((g) => g.id));
    try {
      const snap = await api(`/api/projects/${encodeURIComponent(project.id)}/groups`, {
        method: "POST",
        body: JSON.stringify({ name, sourceMockupIds: ids }),
      });
      const created = snap.projects.find((p) => p.id === project.id)?.groups.find((g) => !before.has(g.id));
      $("#mergeModal").hidden = true;
      if (created) {
        view = "group";
        groupId = created.id;
      }
      syncHash();
      applySnapshot(snap);
      toast(`Created ${name}. Its plan defaults to “From sources”.`);
    } catch (e) {
      $("#mergeHint").textContent = e.message;
    }
  }

  async function hibernate(group) {
    const project = currentProject();
    if (!project) return;
    try {
      const snap = await api(`/api/projects/${encodeURIComponent(project.id)}/groups/${encodeURIComponent(group.id)}/hibernate`, {
        method: "POST",
        body: "{}",
      });
      if (groupId === group.id) {
        groupId = null;
        previewId = null;
      }
      hibOpen = false;
      syncHash();
      applySnapshot(snap);
      toast(`Hibernated ${group.name}`);
    } catch (e) {
      toast(e.message);
    }
  }

  async function restore(group) {
    const project = currentProject();
    if (!project) return;
    try {
      const snap = await api(`/api/projects/${encodeURIComponent(project.id)}/groups/${encodeURIComponent(group.id)}/restore`, {
        method: "POST",
        body: "{}",
      });
      view = "group";
      groupId = group.id;
      previewId = null;
      hibOpen = false;
      syncHash();
      applySnapshot(snap);
      toast(`Restored ${group.name}`);
    } catch (e) {
      toast(e.message);
    }
  }

  async function unqueue(groupIdValue) {
    const project = currentProject();
    if (!project) return;
    try {
      const snap = await api(`/api/projects/${encodeURIComponent(project.id)}/groups/${encodeURIComponent(groupIdValue)}/unqueue`, {
        method: "POST",
        body: "{}",
      });
      applySnapshot(snap);
      toast("Group reopened");
    } catch (e) {
      toast(e.message);
    }
  }

  async function generateImplementationPrompt() {
    const project = currentProject();
    if (!project) return;
    try {
      const res = await api(`/api/projects/${encodeURIComponent(project.id)}/implementation`, { method: "POST", body: "{}" });
      sidebarMode = "prompt";
      applySnapshot(res);
      toast("Implementation prompt generated");
    } catch (e) {
      toast(e.message);
    }
  }

  async function generatePrompt() {
    const project = currentProject();
    if (!project) return;
    const err = settingsError(project);
    if (err) {
      toast(err);
      return;
    }
    try {
      const res = await api(`/api/projects/${encodeURIComponent(project.id)}/iterations`, {
        method: "POST",
        body: JSON.stringify(settingsPayload(project)),
      });
      if (res.queuedOnly) {
        settingsState = null;
        sidebarMode = "settings";
        applySnapshot(res);
        toast(`Queued ${res.queued?.length || 0} group(s) for implementation`);
        return;
      }
      sidebarMode = "prompt";
      applySnapshot(res);
      toast(
        res.kind === "implementation"
          ? res.reused
            ? "Same implementation handoff as before. Reused it."
            : "Implementation prompt generated"
          : res.reused
            ? `Same plan as iteration ${res.iteration}. Nothing changed.`
            : res.overwrote
              ? `Updated iteration ${res.iteration} (the agent hadn't picked it up yet)`
              : "Prompt generated. Copy it into Claude Code."
      );
    } catch (e) {
      toast(e.message);
    }
  }

  async function addGroup() {
    const project = currentProject();
    if (!project) return;
    const name = window.prompt("New group name");
    if (!name || !name.trim()) return;
    try {
      const snap = await api(`/api/projects/${encodeURIComponent(project.id)}/groups`, {
        method: "POST",
        body: JSON.stringify({ name: name.trim() }),
      });
      const created = snap.projects.find((p) => p.id === project.id)?.groups.find((g) => g.name === name.trim());
      if (created) {
        view = "group";
        groupId = created.id;
        previewId = null;
      }
      syncHash();
      applySnapshot(snap);
    } catch (e) {
      toast(e.message);
    }
  }

  async function createProject() {
    const name = $("#npName").value.trim();
    const groups = $("#npGroups").value.trim();
    const initialPrompt = $("#npPrompt").value.trim();
    const appPath = $("#npApp").value.trim();
    const variantCount = Number($("#npVariants").value) || 4;
    if (!name) {
      $("#npHint").textContent = "A project name is required.";
      return;
    }
    const before = new Set((state?.projects || []).map((p) => p.id));
    try {
      const snap = await api("/api/projects", {
        method: "POST",
        body: JSON.stringify({ name, groups, initialPrompt, appPath, variantCount }),
      });
      const project =
        snap.projects.find((p) => !before.has(p.id)) ||
        snap.projects.find((p) => p.name === name) ||
        snap.projects[snap.projects.length - 1];
      projectId = project?.id || null;
      groupId = null;
      previewId = null;
      view = "group";
      sidebarMode = "settings";
      settingsState = null;
      syncHash();
      $("#newProjectModal").hidden = true;
      applySnapshot(snap);
      toast(`Created ${name}`);
    } catch (e) {
      $("#npHint").textContent = e.message;
    }
  }

  /* ---------------------------------------------------------------- events */

  document.addEventListener("click", async (e) => {
    // Card checkboxes toggle natively; the change handler records them.
    if (e.target.closest(".selbox")) {
      e.stopPropagation();
      return;
    }

    const statusBtn = e.target.closest("[data-set-status]");
    if (statusBtn) {
      e.preventDefault();
      e.stopPropagation();
      await setProjectStatus(statusBtn.dataset.setStatus, statusBtn.dataset.status);
      return;
    }

    const filterBtn = e.target.closest("[data-index-filter]");
    if (filterBtn) {
      const st = filterBtn.dataset.indexFilter;
      if (indexFilter.has(st)) indexFilter.delete(st);
      else indexFilter.add(st);
      localStorage.setItem("mockuphub.indexFilter", JSON.stringify([...indexFilter]));
      render();
      return;
    }

    const openBtn = e.target.closest("[data-open-project]");
    if (openBtn) {
      e.preventDefault();
      openProject(openBtn.dataset.openProject);
      return;
    }

    const vbtn = e.target.closest(".verdict button");
    if (vbtn) {
      e.preventDefault();
      e.stopPropagation();
      await toggleVerdict(vbtn.closest(".verdict").dataset.verdictFor, vbtn.dataset.v);
      return;
    }

    if (e.target.closest("[data-compare-selected]")) {
      openCompare([...selected]);
      return;
    }
    if (e.target.closest("[data-fork-selected]")) {
      await createGroupFrom([...selected]);
      return;
    }
    if (e.target.closest("[data-clear-selected]")) {
      selected = new Set();
      render();
      return;
    }
    if (e.target.closest("[data-merge-groups]")) {
      openMergeDialog();
      return;
    }
    if (e.target.closest("[data-merge-submit]")) {
      await submitMerge();
      return;
    }
    if (e.target.closest("[data-close='merge']")) {
      $("#mergeModal").hidden = true;
      return;
    }

    const compareBase = e.target.closest("[data-compare-base]");
    if (compareBase) {
      const hit = findMockupInProject(currentProject(), compareBase.dataset.compareBase);
      if (hit?.mockup.parentId) openCompare([hit.mockup.parentId, hit.mockup.id]);
      return;
    }

    const layoutBtn = e.target.closest("[data-compare-layout]");
    if (layoutBtn) {
      setCompareLayout(layoutBtn.dataset.compareLayout);
      return;
    }
    if (e.target.closest("[data-onion-blink]")) {
      blinkOnion();
      return;
    }
    if (e.target.closest("[data-onion-swap]")) {
      swapCompare();
      return;
    }
    const paneBtn = e.target.closest("[data-focus-pane]");
    if (paneBtn) {
      focusPane(Number(paneBtn.dataset.focusPane));
      return;
    }

    if (e.target.closest("[data-clear-pin]")) {
      pendingPin = null;
      updatePreviewChrome();
      return;
    }

    const keepDel = e.target.closest("[data-keep-del]");
    if (keepDel) {
      const [mid, kid] = keepDel.dataset.keepDel.split("|");
      await removeKeep(mid, kid);
      return;
    }

    const promote = e.target.closest("[data-promote]");
    if (promote) {
      const ctx = previewContext();
      const msg = ctx?.mockup.messages[Number(promote.dataset.promote)];
      if (msg) await addRule(msg.text, promote.dataset.scope === "group" ? ctx.group.id : null);
      return;
    }

    const ruleDel = e.target.closest("[data-rule-del]");
    if (ruleDel) {
      await removeRule(ruleDel.dataset.ruleDel);
      return;
    }

    const useSel = e.target.closest("[data-use-selected]");
    if (useSel && settingsState) {
      const choice = settingsState.choices[useSel.dataset.useSelected];
      if (choice) {
        choice.sourceIds = [...selected];
        choice.mode = "sources";
      }
      renderSettings(currentProject());
      return;
    }

    if (e.target.closest("[data-key-help]")) {
      $("#keyHelp").hidden = !$("#keyHelp").hidden;
      return;
    }

    const closeBtn = e.target.closest("[data-close-group]");
    if (closeBtn) {
      e.preventDefault();
      e.stopPropagation();
      const project = currentProject();
      const group = project?.groups.find((g) => g.id === closeBtn.dataset.closeGroup);
      if (group) await hibernate(group);
      return;
    }

    const tab = e.target.closest("[data-group]");
    if (tab) {
      view = "group";
      groupId = tab.dataset.group;
      previewId = null;
      syncHash();
      resolveScope();
      render();
      hidePreview();
      return;
    }

    if (e.target.closest("[data-implementation]")) {
      view = "implementation";
      groupId = IMPLEMENTATION;
      previewId = null;
      syncHash();
      resolveScope();
      render();
      hidePreview();
      return;
    }

    if (e.target.closest("[data-impl-prompt]")) {
      await generateImplementationPrompt();
      return;
    }

    const unqueueBtn = e.target.closest("[data-unqueue]");
    if (unqueueBtn) {
      await unqueue(unqueueBtn.dataset.unqueue);
      return;
    }

    const restoreBtn = e.target.closest("[data-restore-group]");
    if (restoreBtn) {
      const project = currentProject();
      const group = project?.groups.find((g) => g.id === restoreBtn.dataset.restoreGroup);
      if (group) await restore(group);
      return;
    }

    if (e.target.closest("[data-hib-toggle]")) {
      hibOpen = !hibOpen;
      renderTabs(currentProject());
      return;
    }

    if (e.target.closest("[data-add-group]")) {
      await addGroup();
      return;
    }

    const collapseAll = e.target.closest("[data-collapse-all]");
    if (collapseAll) {
      const project = currentProject();
      const group = currentGroup(project);
      if (!group) return;
      const gens = group.generations;
      const expand = collapseAll.dataset.collapseAll === "expand";
      gens.forEach((g) => {
        const k = genKey(project, group, g.index);
        // "Collapse older" keeps the latest generation open.
        if (expand) collapsedGens.delete(k);
        else if (g.index !== group.latestGeneration) collapsedGens.add(k);
      });
      if (expand) collapsedGens.forEach((k) => k.startsWith(`${project.id}/${group.id}/`) && collapsedGens.delete(k));
      saveCollapsed();
      render();
      return;
    }

    const collapse = e.target.closest("[data-collapse]");
    if (collapse && !e.target.closest("[data-history], [data-open], a, input") && (e.target.closest(".genchev") || !e.target.closest("button"))) {
      const k = collapse.dataset.collapse;
      if (collapsedGens.has(k)) collapsedGens.delete(k);
      else collapsedGens.add(k);
      saveCollapsed();
      render();
      return;
    }

    const history = e.target.closest("[data-history]");
    if (history) {
      const project = currentProject();
      const group = currentGroup(project);
      if (!group) return;
      const key = `${project.id}/${group.id}`;
      if (showHistory.has(key)) showHistory.delete(key);
      else showHistory.add(key);
      render();
      return;
    }

    const pick = e.target.closest("[data-pick]");
    if (pick) {
      e.preventDefault();
      e.stopPropagation();
      await pickWinner(pick.dataset.pick);
      return;
    }

    const unpick = e.target.closest("[data-unpick]");
    if (unpick) {
      e.preventDefault();
      e.stopPropagation();
      await unpickWinner(unpick.dataset.unpick);
      return;
    }

    const open = e.target.closest("[data-open]");
    if (open) {
      e.preventDefault();
      openPreview(open.dataset.open);
      return;
    }

    const branch = e.target.closest("[data-settings-branch]");
    if (branch) {
      settingsState.branch = branch.dataset.settingsBranch;
      renderSettings(currentProject());
      return;
    }

    if (e.target.closest("[data-settings-reset]")) {
      settingsState.branch = null;
      renderSettings(currentProject());
      return;
    }

    if (e.target.closest("[data-close='new']")) {
      $("#newProjectModal").hidden = true;
      return;
    }
  });

  document.addEventListener("change", (e) => {
    const sel = e.target.closest("[data-select]");
    if (sel) {
      if (sel.checked) selected.add(sel.dataset.select);
      else selected.delete(sel.dataset.select);
      render();
      return;
    }
    const sync = e.target.closest("[data-sync-scroll]");
    if (sync) {
      syncScroll = sync.checked;
      return;
    }
    const compareWith = e.target.closest("[data-compare-with]");
    if (compareWith) {
      if (compareWith.value) openCompare(oldestFirst(currentProject(), [compareWith.dataset.compareWith, compareWith.value]));
      return;
    }
    const onionRange = e.target.closest("[data-onion]");
    if (onionRange) {
      setOnionOpacity(onionRange.value, true);
      return;
    }
    if (!settingsState) return;
    const project = currentProject();
    const groupToggle = e.target.closest("[data-set-group]");
    if (groupToggle) {
      const choice = settingsState.choices[groupToggle.dataset.setGroup];
      if (choice) choice.on = groupToggle.checked;
      renderSettings(project);
      return;
    }
    const mode = e.target.closest("[data-set-mode]");
    if (mode) {
      const choice = settingsState.choices[mode.dataset.setMode];
      if (choice) {
        choice.mode = mode.value;
        if (!choice.countTouched) choice.variantCount = mode.value === "revise" ? 1 : 4;
        if (mode.value === "queue") {
          const group = project?.groups.find((g) => g.id === mode.dataset.setMode);
          const base = baseOf(group);
          if (base) {
            choice.queueMockupId = base.id;
            choice.queueTouched = false;
          }
        }
      }
      renderSettings(project);
      return;
    }
    const count = e.target.closest("[data-set-count]");
    if (count) {
      const id = count.dataset.setCount;
      if (id === "fresh") settingsState.freshCount = Number(count.value);
      else if (settingsState.choices[id]) {
        settingsState.choices[id].variantCount = Number(count.value);
        settingsState.choices[id].countTouched = true;
      }
      updateSettingsHint(project);
      return;
    }
    const budget = e.target.closest("[data-set-budget]");
    if (budget) {
      const id = budget.dataset.setBudget;
      if (id === "fresh") settingsState.freshBudget = budget.value;
      else if (settingsState.choices[id]) settingsState.choices[id].changeBudget = budget.value;
      return;
    }
    const fid = e.target.closest("[data-set-fidelity]");
    if (fid) {
      setFidelity(fid.dataset.setFidelity, fid.value);
      return;
    }
    const keep = e.target.closest("[data-set-keep]");
    if (keep) {
      const gid = keep.dataset.setKeep;
      const choice = settingsState.choices[gid];
      const group = project?.groups.find((g) => g.id === gid);
      if (choice && group) {
        const all = keepsOf(group).map((k) => k.id);
        const current = new Set(choice.keepIds || all);
        if (keep.checked) current.add(keep.value);
        else current.delete(keep.value);
        choice.keepIds = all.filter((id) => current.has(id));
      }
      updateSettingsHint(project);
      return;
    }
    const ref = e.target.closest("[data-set-ref]");
    if (ref) {
      const choice = settingsState.choices[ref.dataset.setRef];
      if (choice) {
        const set = new Set(choice.referenceGroupIds);
        if (ref.checked) set.add(ref.value);
        else set.delete(ref.value);
        choice.referenceGroupIds = [...set];
      }
      return;
    }
    const bl = e.target.closest("[data-set-baseline]");
    if (bl) {
      const choice = settingsState.choices[bl.dataset.setBaseline];
      if (choice) choice.requestBaseline = bl.checked;
      return;
    }
    const queue = e.target.closest("[data-queue-mockup]");
    if (queue) {
      const choice = settingsState.choices[queue.dataset.queueMockup];
      if (choice) {
        choice.queueMockupId = queue.value;
        choice.queueTouched = true;
      }
      updateSettingsHint(project);
    }
  });

  document.addEventListener("submit", async (e) => {
    const form = e.target.closest("[data-rule-form]");
    if (!form) return;
    e.preventDefault();
    const text = form.elements.text.value.trim();
    if (!text) return;
    const snap = await addRule(text, form.elements.scope.value || null);
    if (snap) form.elements.text.value = "";
  });

  document.addEventListener("input", (e) => {
    const onionRange = e.target.closest?.("[data-onion]");
    if (onionRange) setOnionOpacity(onionRange.value, false);
  });

  document.addEventListener("input", (e) => {
    if (!settingsState) return;
    if (e.target.id === "settingsProjectNote") {
      settingsState.projectNote = e.target.value;
      return;
    }
    const note = e.target.closest("[data-set-note]");
    if (note) {
      const choice = settingsState.choices[note.dataset.setNote];
      if (choice) choice.note = note.value;
      updateSettingsHint(currentProject());
    }
  });

  // Hovering a pinned log line highlights its pin, and the reverse.
  document.addEventListener("mouseover", (e) => {
    const el = e.target.closest("[data-pin-ref]");
    $$(".pin.hl, .pinrect.hl, .msgline.hl, .chip.hl").forEach((x) => x.classList.remove("hl"));
    if (!el || $("#preview").hidden) return;
    const ref = el.dataset.pinRef;
    $$(`[data-pin-ref="${CSS.escape(ref)}"]`).forEach((x) => x.classList.add("hl"));
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && e.target.matches?.(".pcard[data-open-project]")) {
      e.preventDefault();
      openProject(e.target.dataset.openProject);
      return;
    }
  });

  document.addEventListener("keydown", (e) => {
    const typing = e.target && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName);
    const previewOpen = !$("#preview").hidden;
    if (e.key === "Escape") {
      if (!$("#newProjectModal").hidden) return void ($("#newProjectModal").hidden = true);
      if (!$("#mergeModal").hidden) return void ($("#mergeModal").hidden = true);
      if (previewOpen) {
        if (!$("#keyHelp").hidden) return void ($("#keyHelp").hidden = true);
        if (annotate) return setAnnotate(false);
        if (typing && (inputMode === "keep" || pendingPin)) {
          setInputMode("feedback");
          pendingPin = null;
          updatePreviewChrome();
          e.target.blur();
          return;
        }
        if (typing) return void e.target.blur();
        return closePreview();
      }
    }
    if (!previewOpen || typing || e.ctrlKey || e.metaKey || e.altKey) return;
    const key = e.key.toLowerCase();
    const digit = /^Digit([1-4])$/.exec(e.code || "");
    if (digit && e.shiftKey) {
      e.preventDefault();
      focusPane(Number(digit[1]) - 1);
      return;
    }
    if (digit && !e.shiftKey && Number(digit[1]) <= 3) {
      e.preventDefault();
      toggleVerdict(previewId, VERDICTS[Number(digit[1]) - 1][0]);
      return;
    }
    if (e.key === "?") {
      e.preventDefault();
      $("#keyHelp").hidden = !$("#keyHelp").hidden;
      return;
    }
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      stepPreview(-1);
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      stepPreview(1);
    } else if (key === "m") {
      e.preventDefault();
      toggleMobile();
    } else if (key === "o" && compareIds?.length === 2) {
      e.preventDefault();
      setCompareLayout(onionOn() ? "side" : "onion");
    } else if (key === "b" && onionOn()) {
      e.preventDefault();
      blinkOnion();
    } else if (key === "p") {
      e.preventDefault();
      const hit = findMockupInProject(currentProject(), previewId);
      if (hit && !hit.mockup.baseline && !$("#previewPick").disabled) togglePick(previewId);
    } else if (key === "k") {
      e.preventDefault();
      setInputMode("keep");
      $("#chatInput").focus();
    } else if (key === "a") {
      e.preventDefault();
      setAnnotate(!annotate);
    } else if (key === "f") {
      e.preventDefault();
      setInputMode("feedback");
      $("#chatInput").focus();
    } else if (key === "c") {
      e.preventDefault();
      const hit = findMockupInProject(currentProject(), previewId);
      if (!hit || hit.mockup.baseline) return;
      toggleSelected(previewId);
      updatePreviewChrome();
      toast(selected.has(previewId) ? `Selected · ${selected.size} total` : `Deselected · ${selected.size} total`);
    }
  });

  window.addEventListener("resize", () => {
    if (!$("#preview").hidden) fitPreview();
  });

  window.addEventListener("hashchange", () => {
    resolveScope();
    render();
    if (previewId) renderPreview(true);
    else hidePreview();
  });

  $("#projectsBtn").addEventListener("click", openIndex);

  $("#newProjectBtn").addEventListener("click", () => {
    $("#npName").value = "";
    $("#npGroups").value = "";
    $("#npPrompt").value = "";
    $("#npApp").value = "";
    $("#npVariants").value = "4";
    $("#npHint").textContent = "";
    $("#newProjectModal").hidden = false;
    $("#npName").focus();
  });

  $("#npCreate").addEventListener("click", createProject);
  $("#generatePromptBtn").addEventListener("click", generatePrompt);
  $("#sideToggle").addEventListener("click", () => {
    sidebarMode = "settings";
    renderSidebar(currentProject());
  });
  $("#viewPromptBtn").addEventListener("click", () => {
    sidebarMode = "prompt";
    renderSidebar(currentProject());
  });

  $("#previewClose").addEventListener("click", closePreview);
  $("#prevBtn").addEventListener("click", () => stepPreview(-1));
  $("#nextBtn").addEventListener("click", () => stepPreview(1));
  $("#previewPick").addEventListener("click", () => previewId && togglePick(previewId));
  $("#mobileToggle").addEventListener("click", toggleMobile);
  $("#keepBtn").addEventListener("click", () => {
    setInputMode(inputMode === "keep" ? "feedback" : "keep");
    $("#chatInput").focus();
  });
  $("#annotateBtn").addEventListener("click", () => setAnnotate(!annotate));
  $("#selectBtn").addEventListener("click", () => {
    toggleSelected(previewId);
    updatePreviewChrome();
  });
  syncMobileToggle();

  $("#chatForm").addEventListener("submit", (e) => {
    e.preventDefault();
    sendFeedback($("#chatInput").value);
  });

  $("#copyPrompt").addEventListener("click", async () => {
    const prompt = currentProject()?.prompt?.prompt;
    if (!prompt) return;
    const ok = await copyText(prompt);
    toast(ok ? "Prompt copied. Paste it into Claude Code." : "Could not access the clipboard");
  });

  $("#openJson").addEventListener("click", () => {
    const project = currentProject();
    const file = project?.prompt?.file;
    if (project && file) window.open(projectFileUrl(project, file), "_blank", "noopener");
  });

  $("#openMd").addEventListener("click", () => {
    const project = currentProject();
    const file = project?.prompt?.mdFile;
    if (project && file) window.open(projectFileUrl(project, file), "_blank", "noopener");
  });

  $("#scanBtn").addEventListener("click", async () => {
    const btn = $("#scanBtn");
    btn.disabled = true;
    btn.classList.add("spinning");
    try {
      const snap = await api("/api/scan", { method: "POST" });
      applySnapshot(snap);
      toast(`Scanned · ${snap.counts?.mockups ?? "?"} mockups`);
    } catch (e) {
      toast(e.message);
    } finally {
      btn.disabled = false;
      btn.classList.remove("spinning");
    }
  });

  setInterval(() => {
    if (document.hidden) return;
    if (!$("#preview").hidden) return;
    const ae = document.activeElement;
    if (ae && (ae.tagName === "TEXTAREA" || ae.tagName === "INPUT" || ae.tagName === "SELECT")) return;
    load().catch(() => {});
  }, 3500);

  load(true).catch((e) => {
    $("#stage").innerHTML = `<div class="empty big"><b>Can't reach the hub</b>${esc(e.message)}</div>`;
  });
})();
