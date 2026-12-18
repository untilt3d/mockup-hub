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
  let sidebarMode = "settings"; // "settings" | "prompt"
  let settingsState = null;
  let view = "group"; // "group" | "implementation" | "index"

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

  function ratedOf(group) {
    const gen = latestGen(group);
    return gen ? gen.mockups.filter((m) => m.stars != null) : [];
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

  const starsHtml = (id, rating, size = "") =>
    `<span class="stars ${size}" data-star="${esc(id)}">${[1, 2, 3, 4, 5]
      .map((i) => `<button type="button" data-v="${i}" class="${i <= (rating || 0) ? "on" : ""}" aria-label="${i} of 5 stars">★</button>`)
      .join("")}</span>`;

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
    const cards = projects
      .map((p) => {
        const desc = String(p.initialPrompt || "").trim();
        return `<button type="button" class="pcard ${p.id === projectId ? "on" : ""}" data-open-project="${esc(p.id)}">
          <b class="pcard-title">${esc(p.name)}</b>
          <p class="pcard-desc ${desc ? "" : "none"}">${desc ? esc(desc) : "No description"}</p>
          <div class="pcard-meta">
            <span title="${esc(p.lastActivityAt || "")}">${esc(timeAgo(p.lastActivityAt || p.createdAt))}</span>
            <span>·</span>
            <span>${plural(p.groupCount ?? 0, "group")} · ${plural(p.mockupCount ?? 0, "mockup")}</span>
            ${p.queuedCount ? `<span class="q">${p.queuedCount} queued</span>` : ""}
          </div>
        </button>`;
      })
      .join("");
    stage.innerHTML = `<div class="pindex-head"><h1>Projects</h1><span class="faint">${plural(projects.length, "project")} · most recent first</span></div><div class="pindex">${cards}</div>`;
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
    const sections = group.generations
      .map((gen) => {
        const isLatest = gen.index === group.latestGeneration;
        const base = gen.baseMockupId ? findMockupInProject(project, gen.baseMockupId) : null;
        const sources = (gen.sourceMockupIds || []).map((id) => findMockupInProject(project, id)).filter(Boolean);
        const visible = gen.mockups.filter((m) => show || !m.hidden);
        const winner = gen.mockups.find((m) => m.winner) || null;
        const rated = gen.mockups.filter((m) => m.stars != null);
        const hidden = gen.mockups.filter((m) => m.hidden).length;
        const decision = winner
          ? `winner ${winner.variant}`
          : gen.mode === "fresh"
            ? "fresh"
            : rated.length
              ? "ratings"
              : "waiting";
        return `<section class="gen ${isLatest ? "latest" : ""}">
          <div class="genhead">
            <span class="gennum">Generation ${gen.index}</span>
            <span class="badge mode">${esc(gen.mode)}</span>
            <span class="badge decision">${esc(decision)}</span>
            <span class="faint">iteration ${gen.iteration}</span>
            ${hidden && !show ? `<button class="linkish" data-history="1">${hidden} hidden · show history</button>` : ""}
            ${isLatest ? `<span class="chip latest">latest</span>` : ""}
          </div>
          ${base ? renderBase(base, "base") : ""}
          ${sources.length ? `<div class="sources">${sources.map((s) => renderBase(s, "rated source")).join("")}</div>` : ""}
          <div class="mgrid">${visible.map((m) => renderCard(project, group, gen, m, isLatest)).join("")}</div>
          ${!visible.length ? `<div class="empty">${isLatest ? "Waiting for the agent. Generate the prompt in the panel on the right." : "No mockups in this generation."}</div>` : ""}
        </section>`;
      })
      .join("");

    const hiddenCount = group.generations.reduce((n, gen) => n + gen.mockups.filter((m) => m.hidden).length, 0);
    const latestMockups = latestGen(group)?.mockups || [];
    const ratedLatest = latestMockups.filter((m) => m.stars != null).length;
    const groupWinner = winnerOf(group);
    const ratedPct = latestMockups.length ? Math.round((ratedLatest / latestMockups.length) * 100) : 0;
    stage.innerHTML = `
      <div class="grouphead">
        <div>
          <div class="ttl">
            <h1>${esc(group.name)}</h1>
            <div class="stats">
              <span class="stat"><b>${group.mockupCount}</b>mockups</span>
              <span class="stat"><b>${ratedLatest}</b>rated</span>
              <span class="stat ${groupWinner ? "" : "warn"}"><b>${groupWinner ? esc(groupWinner.variant) : "—"}</b>${groupWinner ? "winner" : "no winner"}</span>
            </div>
          </div>
          <div class="sub">${esc(project.name)} · ${group.generationCount} gen · latest generation ${group.latestGeneration || "—"}</div>
        </div>
        <div class="head-actions">
          ${hiddenCount ? `<span class="faint">${hiddenCount} hidden</span>` : ""}
          <button class="switch ${show ? "on" : ""}" type="button" role="switch" aria-checked="${show}" data-history="1"><i></i>Show history</button>
        </div>
        <div class="prog" title="${ratedLatest} of ${latestMockups.length} rated in the latest generation"><i style="width:${ratedPct}%"></i></div>
      </div>`;
    stage.innerHTML += `
      ${sections || `<div class="empty big"><b>Waiting for the first generation</b>Copy the initial prompt on the right into chat.</div>`}`;
  }

  function renderBase(hit, label) {
    const m = hit.mockup;
    return `<div class="basecard" role="button" tabindex="0" data-open="${esc(m.id)}">
      <span class="tag">${esc(label)}${hit.generation ? " · gen " + hit.generation.index : ""}</span>
      <b>${esc(m.variant)}</b>
      ${starsHtml(m.id, m.stars, "sm")}
      <span class="faint">${esc(m.notes || m.title || "")}</span>
    </div>`;
  }

  function renderCard(project, group, gen, m, isLatest) {
    return `<article class="mcard ${m.winner ? "winner" : ""} ${m.hidden ? "ishidden" : ""}" data-mockup="${esc(m.id)}">
      <div class="mframe" data-fit data-open="${esc(m.id)}"><iframe src="${esc(m.url)}" loading="lazy" title="${esc(m.title)}"></iframe><span class="bigv">${esc(m.variant)}</span><span class="openhint">Open preview</span><div class="tstrip">${starsHtml(m.id, m.stars, "sm")}<span>${m.stars ? m.stars + "★" : "rate"}</span></div></div>
      <div class="mcardbody">
        <div class="mfoot">
          <span class="mv">${esc(m.variant)}</span>
          ${m.winner ? `<span class="badge win">winner</span>` : ""}
          ${m.hidden ? `<span class="badge">hidden</span>` : ""}
          <span class="fb">${m.feedbackCount} msg</span>
        </div>
        ${m.notes ? `<div class="mnotes">${esc(m.notes)}</div>` : ""}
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
          <span class="fb">${item.stars ? item.stars + "★" : "unrated"}</span>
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
      $("#promptStatus").innerHTML = `<span>${prompt.updatedAt ? "saved " + esc(String(prompt.updatedAt).replace("T", " ").slice(0, 16)) : ""}</span><span>${bits.join(" · ") || "—"}</span>`;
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

  function ensureSettingsState(project) {
    if (!settingsState || settingsState.projectId !== project.id) {
      settingsState = { projectId: project.id, branch: null, choices: {}, projectNote: "" };
    }
    const active = activeGroups(project);
    const ids = new Set(active.map((g) => g.id));
    for (const id of Object.keys(settingsState.choices)) {
      if (!ids.has(id)) delete settingsState.choices[id];
    }
    for (const group of active) {
      const latest = latestGen(group);
      const winner = winnerOf(group);
      const rated = ratedOf(group);
      const defaultMockup = winner?.id || rated[0]?.id || latest?.mockups[0]?.id || null;
      let choice = settingsState.choices[group.id];
      if (!choice) {
        const mode = winner ? "evolve" : rated.length ? "ratings" : "fresh";
        choice = settingsState.choices[group.id] = {
          on: true,
          mode,
          note: "",
          queueMockupId: defaultMockup,
          queueTouched: false,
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

  function renderSettings(project) {
    const body = $("#settingsBody");
    const active = activeGroups(project);
    const queued = project.implementation?.length || 0;
    const queuedNote = queued
      ? `<div class="queued-note"><span>${queued} group${queued === 1 ? "" : "s"} queued for implementation.</span><button class="linkish" data-implementation="1">View queue →</button></div>`
      : "";

    if (!active.length) {
      body.innerHTML = `<div class="empty">${
        queued
          ? "All active groups are queued for implementation."
          : "No active groups. Restore one from the Hibernated menu."
      }${queued ? `<br><button class="btn sm primary" data-impl-prompt="1">Generate implementation prompt</button>` : ""}</div>`;
      $("#settingsHint").textContent = queued ? "Generate the implementation prompt when the queue is complete." : "";
      $("#generatePromptBtn").disabled = true;
      return;
    }

    if (!settingsState.branch) {
      body.innerHTML = `${queuedNote}<div class="ask">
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
      body.innerHTML = `${queuedNote}<div class="freshbranch">
        <button class="linkish" data-settings-reset="1">← Change</button>
        <h3>Project-level fresh prompt</h3>
        <p class="faint">Every current group gets a fresh generation. The note can add or redefine groups. To skip a group, hibernate or queue it first.</p>
        <label>Project note<textarea id="settingsProjectNote" placeholder="Explore bolder directions; add a group for the command palette.">${esc(settingsState.projectNote)}</textarea></label>
      </div>`;
      updateSettingsHint(project);
      return;
    }

    body.innerHTML = `${queuedNote}<div class="branchbar"><button class="linkish" data-settings-reset="1">← Change</button><span class="faint">Choose groups and a mode for each</span></div>${active
      .map((group) => renderSettingsGroup(group, settingsState.choices[group.id]))
      .join("")}`;
    updateSettingsHint(project);
  }

  function renderSettingsGroup(group, choice) {
    const latest = latestGen(group);
    const winner = winnerOf(group);
    const rated = ratedOf(group);
    const mockups = latest?.mockups || [];
    const queueSelected = choice.queueMockupId;
    return `<div class="gchoice ${choice.on ? "on" : ""}">
      <label class="gcheck"><input type="checkbox" data-set-group="${esc(group.id)}" ${choice.on ? "checked" : ""}><b>${esc(group.name)}</b>
        <span class="faint">${group.generationCount} gen · ${winner ? "winner " + winner.variant : rated.length ? rated.length + " rated" : "no data"}</span></label>
      ${
        choice.on
          ? `<div class="modes">
              ${modeOption({
                id: group.id,
                value: "evolve",
                label: "Evolve from base",
                sub: winner ? "base " + winner.variant : "needs a picked winner",
                checked: choice.mode === "evolve",
                disabled: !winner,
              })}
              ${modeOption({
                id: group.id,
                value: "ratings",
                label: "Iterate from ratings",
                sub: rated.length ? rated.map((m) => m.variant + " " + m.stars + "★").join(", ") : "needs a rating",
                checked: choice.mode === "ratings",
                disabled: !rated.length,
              })}
              ${modeOption({
                id: group.id,
                value: "fresh",
                label: "Fresh prompt",
                sub: "no base",
                checked: choice.mode === "fresh",
                disabled: false,
              })}
              ${modeOption({
                id: group.id,
                value: "queue",
                label: "Queue for implementation",
                sub: mockups.length ? "close group · final version" : "needs mockups",
                checked: choice.mode === "queue",
                disabled: !mockups.length,
              })}
            </div>
            ${
              choice.mode === "queue"
                ? `<select class="queueselect" data-queue-mockup="${esc(group.id)}">${mockups
                    .map(
                      (m) =>
                        `<option value="${esc(m.id)}" ${m.id === queueSelected ? "selected" : ""}>${esc(m.variant)}${m.winner ? " (winner)" : ""}${m.hidden ? " (hidden)" : ""} · ${m.stars ? m.stars + "★" : "unrated"}</option>`
                    )
                    .join("")}</select>`
                : ""
            }
            <textarea data-set-note="${esc(group.id)}" placeholder="What should change in this section?">${esc(choice.note)}</textarea>`
          : `<div class="skipnote faint">Skipped. This group gets no new generation.</div>`
      }
    </div>`;
  }

  function selectedSettings(project) {
    const active = activeGroups(project);
    const selected = active.filter((g) => settingsState?.choices?.[g.id]?.on);
    return { active, selected };
  }

  function settingsError(project) {
    if (!settingsState?.branch) return "Choose Yes or No.";
    if (settingsState.branch === "no") return "";
    const { active, selected } = selectedSettings(project);
    if (!active.length) return "";
    if (!selected.length) return "Select at least one group.";
    for (const group of selected) {
      const choice = settingsState.choices[group.id];
      if (choice.mode === "evolve" && !winnerOf(group)) return `"${group.name}" needs a picked winner for evolve.`;
      if (choice.mode === "ratings" && !ratedOf(group).length) return `"${group.name}" needs a rating for ratings mode.`;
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
    const { active, selected } = selectedSettings(project);
    if (!selected.length) return "";
    const queueCount = selected.filter((g) => settingsState.choices[g.id].mode === "queue").length;
    const genCount = selected.length - queueCount;
    if (queueCount && !genCount) {
      return selected.length === active.length
        ? "All active groups will be queued, and Generate prompt will create the implementation prompt."
        : "Queuing closes a group. To get an iteration prompt, give at least one other group a generation mode.";
    }
    if (queueCount && genCount) {
      return `${queueCount} group${queueCount === 1 ? "" : "s"} will be queued; ${genCount} will generate a new generation.`;
    }
    return "Ready. Generate prompt saves a new iteration.";
  }

  function updateSettingsHint(project) {
    const hint = $("#settingsHint");
    const btn = $("#generatePromptBtn");
    if (!hint || !btn) return;
    const err = settingsError(project);
    hint.textContent = err || settingsInfo(project);
    hint.classList.toggle("bad", Boolean(err) && Boolean(settingsState?.branch));
    const { selected } = selectedSettings(project);
    const can =
      !err &&
      Boolean(settingsState?.branch) &&
      (settingsState.branch === "no" || selected.length > 0);
    btn.disabled = !can;
  }

  function settingsPayload(project) {
    if (settingsState.branch === "no") {
      return { kind: "project-fresh", projectNote: settingsState.projectNote || "" };
    }
    const { selected } = selectedSettings(project);
    return {
      kind: "iterate",
      groups: selected.map((group) => {
        const choice = settingsState.choices[group.id];
        return {
          id: group.id,
          mode: choice.mode,
          note: choice.note || "",
          mockupId: choice.mode === "queue" ? choice.queueMockupId : undefined,
        };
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

  function fitPreview() {
    const stage = $("#previewStage");
    if (!stage) return;
    const w = stage.clientWidth;
    const h = stage.clientHeight;
    if (!w || !h) return;
    const vp = mobileMode ? MOBILE_VIEWPORT : DESKTOP_VIEWPORT;
    const pad = mobileMode ? 24 : 0;
    let s = Math.min((w - pad * 2) / vp.w, (h - pad * 2) / vp.h);
    if (mobileMode) s = Math.min(s, 1); // never upscale a phone viewport
    stage.classList.toggle("mobile", mobileMode);
    $$(".pframe", stage).forEach((frame) => {
      const iframe = frame.querySelector("iframe");
      frame.style.width = Math.round(vp.w * s) + "px";
      frame.style.height = Math.round(vp.h * s) + "px";
      frame.style.left = Math.round((w - vp.w * s) / 2) + "px";
      frame.style.top = Math.round((h - vp.h * s) / 2) + "px";
      if (iframe) {
        iframe.style.width = vp.w + "px";
        iframe.style.height = vp.h + "px";
        iframe.style.transform = `scale(${s})`;
      }
    });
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

  function mountPreviewFrame(mockup) {
    const stage = $("#previewStage");
    const previous = $$(".pframe", stage);
    const frame = document.createElement("div");
    frame.className = "pframe incoming";
    const iframe = document.createElement("iframe");
    iframe.src = mockup.url;
    iframe.title = mockup.title || mockup.variant;
    frame.appendChild(iframe);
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
    iframe.addEventListener("load", reveal, { once: true });
    setTimeout(reveal, 1400);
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
    const { mockup } = ctx;
    $("#preview").hidden = false;
    if (reloadFrame) mountPreviewFrame(mockup);
    updatePreviewChrome();
    syncHash();
  }

  function updatePreviewChrome() {
    const ctx = previewContext();
    if (!ctx) return;
    const { mockup, gen, list, index, group, project } = ctx;
    $("#previewCounter").textContent = list.length ? `${index + 1} / ${list.length}` : "0 / 0";
    $("#previewTitle").textContent = `${group.name} · ${mockup.variant}`;
    $("#previewSub").textContent = `${project.name} · generation ${gen.index} · ${mockup.title || ""}`;
    $("#previewStars").innerHTML = starsHtml(mockup.id, mockup.stars, "lg");
    const notesEl = $("#previewNotes");
    notesEl.textContent = mockup.notes || "No description for this variant.";
    notesEl.classList.toggle("empty", !mockup.notes);
    notesEl.scrollTop = 0;
    const pick = $("#previewPick");
    pick.disabled = view === "implementation" || mockup.generation !== group.latestGeneration;
    pick.textContent = mockup.winner ? "Unpick" : "Pick this";
    $("#prevBtn").disabled = index <= 0;
    $("#nextBtn").disabled = index >= list.length - 1;
    $("#chatLog").innerHTML = mockup.messages.length
      ? mockup.messages
          .map(
            (m) =>
              `<div class="msgline"><span class="msgtime">${esc(String(m.createdAt || "").replace("T", " ").slice(0, 16))}</span><span class="msgtext">${esc(m.text)}</span></div>`
          )
          .join("")
      : `<div class="chatempty">No feedback yet. New messages are added to the log and never replace older ones.</div>`;
    const log = $("#chatLog");
    if (log) log.scrollTop = log.scrollHeight;
  }

  function hidePreview() {
    $("#preview").hidden = true;
    $("#previewStage").innerHTML = "";
  }

  function openPreview(id) {
    const project = currentProject();
    const hit = findMockupInProject(project, id);
    if (!hit) return;
    previewId = id;
    renderPreview(true);
  }

  function closePreview() {
    previewId = null;
    hidePreview();
    syncHash();
  }

  function stepPreview(delta) {
    const ctx = previewContext();
    if (!ctx) return;
    const next = ctx.list[ctx.index + delta];
    if (!next) return;
    previewId = next.id;
    renderPreview(true);
  }

  /* --------------------------------------------------------------- actions */

  async function setRating(id, value) {
    try {
      const snap = await api(`/api/mockups/${encodeURIComponent(id)}/rating`, {
        method: "POST",
        body: JSON.stringify({ stars: value }),
      });
      applySnapshot(snap, { reloadPreview: false });
      toast(`Saved ${value}★`);
    } catch (e) {
      toast(e.message);
    }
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
    try {
      const snap = await api(`/api/mockups/${encodeURIComponent(previewId)}/feedback`, {
        method: "POST",
        body: JSON.stringify({ text }),
      });
      applySnapshot(snap, { reloadPreview: false });
      $("#chatInput").value = "";
      $("#chatInput").focus();
    } catch (e) {
      toast(e.message);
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
      toast(res.kind === "implementation" ? "Implementation prompt generated" : "Prompt generated. Copy it into Claude Code.");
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
    if (!name) {
      $("#npHint").textContent = "A project name is required.";
      return;
    }
    const before = new Set((state?.projects || []).map((p) => p.id));
    try {
      const snap = await api("/api/projects", {
        method: "POST",
        body: JSON.stringify({ name, groups, initialPrompt }),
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
    const openBtn = e.target.closest("[data-open-project]");
    if (openBtn) {
      e.preventDefault();
      openProject(openBtn.dataset.openProject);
      return;
    }

    const star = e.target.closest(".stars button");
    if (star) {
      e.preventDefault();
      e.stopPropagation();
      const box = star.closest(".stars");
      await setRating(box.dataset.star, Number(star.dataset.v));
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
    const groupToggle = e.target.closest("[data-set-group]");
    if (groupToggle && settingsState) {
      const choice = settingsState.choices[groupToggle.dataset.setGroup];
      if (choice) choice.on = groupToggle.checked;
      renderSettings(currentProject());
      return;
    }
    const mode = e.target.closest("[data-set-mode]");
    if (mode && settingsState) {
      const choice = settingsState.choices[mode.dataset.setMode];
      if (choice) {
        choice.mode = mode.value;
        if (mode.value === "queue") {
          const group = currentProject()?.groups.find((g) => g.id === mode.dataset.setMode);
          const winner = winnerOf(group);
          if (winner) {
            choice.queueMockupId = winner.id;
            choice.queueTouched = false;
          }
        }
      }
      renderSettings(currentProject());
      return;
    }
    const queue = e.target.closest("[data-queue-mockup]");
    if (queue && settingsState) {
      const choice = settingsState.choices[queue.dataset.queueMockup];
      if (choice) {
        choice.queueMockupId = queue.value;
        choice.queueTouched = true;
      }
      updateSettingsHint(currentProject());
    }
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
    }
  });

  document.addEventListener("keydown", (e) => {
    const typing = e.target && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName);
    if (e.key === "Escape") {
      if (!$("#newProjectModal").hidden) return void ($("#newProjectModal").hidden = true);
      if (!$("#preview").hidden) return closePreview();
    }
    if (!$("#preview").hidden && !typing) {
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        stepPreview(-1);
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        stepPreview(1);
      } else if ((e.key === "m" || e.key === "M") && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        toggleMobile();
      }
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
