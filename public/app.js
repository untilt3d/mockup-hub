/* The page: projects, one group's designs, compare, and the implementation queue.
   Every part is a "slot" that is redrawn only when its HTML changed, so live mockups
   are not reloaded and typing is not interrupted. */
(async () => {
  const { esc, el, hit, act, label, summary, latest, reference } = Hub;
  const $ = (s, root = document) => root.querySelector(s);
  const $$ = (s, root = document) => [...root.querySelectorAll(s)];
  const { sorted, baseOf } = Plan;

  const PROJECTS = "__projects";
  const QUEUE = "__implementation";
  const VERDICTS = [["reject", "Reject"], ["maybe", "Maybe"], ["strong", "Strong"]];
  const store = {
    get(key) {
      try {
        return localStorage.getItem(`mockuphub.${key}`);
      } catch {
        return null;
      }
    },
    set(key, value) {
      try {
        localStorage.setItem(`mockuphub.${key}`, value);
      } catch {}
    },
  };
  function savedFilter() {
    try {
      const list = JSON.parse(store.get("indexFilter"));
      if (Array.isArray(list)) return new Set(list);
    } catch {}
    return new Set(["active", "done"]);
  }

  /* What is on screen. Projects and groups are looked up by id, because every
     answer from the server replaces the objects. */
  const S = {
    route: "projects", // projects | group | queue
    projectId: null,
    groupId: null,
    view: null, // compare: { index, ids } with ids only for a hand-picked set
    get project() { return Hub.project(this.projectId); },
    get group() { return this.project?.groups.find((g) => g.id === this.groupId) || null; },
    showPrompt: false,
    json: null, // text of the prompt's JSON file while it is shown
    error: "",
    draft: "", // comment being typed
    keepMode: false,
    query: "",
    filter: savedFilter(),
    open: new Set(), // older generations that are unfolded
  };
  const planner = Planner(S);
  const { actives } = planner;

  /* ------------------------------------------------------------- helpers */

  const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
  const capital = (s) => s[0].toUpperCase() + s.slice(1);
  const allOf = (group) => group.generations.flatMap((g) => g.mockups);
  const generation = (group, index) => (index === 0 ? group.baseline && { index: 0, mockups: [group.baseline] } : group.generations.find((g) => g.index === index)) || null;
  const isNewest = (h) => !h.m.baseline && h.gen === latest(h.group);
  const scrollers = () => $$("[data-scroll]");
  function ago(iso) {
    const days = (Date.now() - Date.parse(iso)) / 864e5;
    return days < 1 ? "today" : days < 2 ? "yesterday" : days < 30 ? `${Math.floor(days)} days ago` : new Date(iso).toLocaleDateString();
  }
  function toast(text) {
    const box = $("#toast");
    box.textContent = text;
    box.classList.add("show");
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => box.classList.remove("show"), 2600);
  }
  async function copy(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {}
    const area = el(`<textarea style="position:fixed;opacity:0"></textarea>`);
    area.value = text;
    document.body.append(area);
    area.select();
    let ok = false;
    try {
      ok = document.execCommand("copy");
    } catch {}
    area.remove();
    return ok;
  }
  function fileUrl(project, file) {
    const rel = String(file).replace(/\\/g, "/").replace(/^\/+/, "").replace(`projects/${project.slug}/`, "");
    return `/projects/${encodeURIComponent(project.slug)}/${rel.split("/").map(encodeURIComponent).join("/")}`;
  }

  /* -------------------------------------------------------- small pieces */

  const verdicts = (m, keys) =>
    m.baseline
      ? ""
      : `<span class="verdicts">${VERDICTS.map(([v, text], i) => `<button type="button" class="${v} ${m.verdict === v ? "on" : ""}" aria-pressed="${m.verdict === v}" data-verdict="${v}" data-id="${m.id}">${text}${keys ? `<kbd>${i + 1}</kbd>` : ""}</button>`).join("")}</span>`;
  const verdictWord = (m) => (m.verdict ? `<span class="sm said-${m.verdict} ${m.verdict}">${capital(m.verdict)}</span>` : "");
  const pillClass = (m) => `pill ${m.verdict || ""} ${m.winner ? "win" : ""}`;
  const pillTitle = (m) => esc(`${m.variant}: ${m.winner ? "winner" : m.verdict || "not judged"}`);
  const pills = (gen) => sorted(gen).map((m) => `<span class="${pillClass(m)}" title="${pillTitle(m)}">${esc(m.variant)}</span>`).join("");
  const pickButton = (h, key) => (isNewest(h) ? `<button type="button" class="btn ${h.m.winner ? "won" : ""}" data-pick="${h.m.id}">${h.m.winner ? "Winner ✓" : "Pick winner"}${key ? "<kbd>P</kbd>" : ""}</button>` : "");
  const refButton = (id) => (id === stage.ref ? "" : `<button type="button" class="btn" data-makeref="${id}" title="R">Use as reference</button>`);
  const shot = (m, name) => `<button class="shot" data-open="${m.id}" aria-label="Open ${esc(name)} full size"><span data-thumb="${m.id}"></span></button>`;
  const card = (m) => `<article class="card" data-card="${m.id}">${shot(m, m.variant)}<div class="info" data-slot="info" data-id="${m.id}"></div></article>`;
  const slot = (name, attrs = "", tag = "div") => `<${tag} data-slot="${name}" ${attrs}></${tag}>`;

  function builtFrom(gen) {
    const base = gen.baseMockupId && hit(gen.baseMockupId);
    if (base) return `Built from ${label(base)}`;
    const from = (gen.sourceMockupIds || []).map(hit).filter(Boolean);
    if (from.length > 3) return `Built from verdicts on ${plural(from.length, "design")}`;
    if (from.length) return `Built from ${from.map(label).join(", ")}`;
    return gen.index === 1 ? "First ideas" : "Fresh ideas";
  }

  /* --------------------------------------------------------------- pages */

  /* Pages hold only the structure. What changes while you work sits in slots. */
  function projectsPage() {
    return `${slot("notices")}<div class="pagehead"><h1>Projects</h1><input class="search" id="search" type="search" placeholder="Search projects" aria-label="Search projects">${slot("filters", `class="seg" aria-label="Show"`, "span")}<span class="grow"></span><button class="btn primary" data-do="newproject">New project</button></div>${slot("projects", `class="projects"`)}`;
  }

  function groupPage() {
    const { group } = S;
    const gens = group.generations.slice().reverse();
    const newest = gens[0];
    const older = (gen) => {
      const open = S.open.has(`${group.key}/${gen.index}`);
      return `<section class="older"><div class="olderhead"><button data-toggle="${gen.index}" aria-expanded="${open}"><span>${open ? "▾" : "▸"}</span><b>Generation ${gen.index}</b><span class="muted sm cut hide-s">${esc(builtFrom(gen))}</span>${slot("pills", `class="pills" data-gen="${gen.index}"`, "span")}</button>${slot("comparebutton", `data-gen="${gen.index}"`, "span")}</div>${open ? `<div class="grid">${sorted(gen).map(card).join("")}</div>` : ""}</section>`;
    };
    return `<div class="two"><div class="stage" data-scroll>${slot("tabs")}${slot("notices")}
      <div class="genhead"><div class="grow"><h1>Generation ${newest?.index || 1}</h1><div class="muted">${newest ? `${slot("count", "", "span")}. ${esc(builtFrom(newest))}` : "Not made yet"}</div></div>${newest ? slot("comparebutton", `data-gen="${newest.index}" data-main`, "span") : ""}</div>
      ${newest ? `<div class="grid">${slot("reference")}${sorted(newest).map(card).join("")}</div>` : slot("waiting")}
      ${gens.length > 1 || group.baseline ? `<div class="genhead earlier"><h2>Earlier</h2></div>` : ""}
      ${gens.slice(1).map(older).join("")}
      ${group.baseline ? `<section class="older"><div class="olderhead"><b class="grow">Original <span class="muted sm">the app before any redesign</span></b><button class="btn" data-open="${group.baseline.id}">Open full size</button></div></section>` : ""}
      <div class="flipper"></div></div>
      ${slot("side", `class="side"`, "aside")}</div>`;
  }

  const queuePage = () => `<div class="stage" data-scroll>${slot("tabs")}${slot("notices")}${slot("queue")}</div>`;

  /* --------------------------------------------------------------- slots */

  function promptPanel() {
    const { prompt } = S.project;
    if (!prompt) return `<p class="muted">No prompt yet.</p>`;
    const status = prompt.replaceable
      ? `Your agent hasn't picked this up yet. Creating it again updates iteration ${prompt.iteration}.`
      : `Iteration ${prompt.iteration}, saved ${ago(prompt.updatedAt)}.`;
    return `<pre class="promptbox" tabindex="0">${esc(S.json ?? prompt.prompt)}</pre><div class="row wrap"><button class="btn primary grow" data-do="copy">Copy prompt</button><button class="btn" data-do="json">${S.json === null ? "Show JSON" : "Show prompt"}</button></div>
      <p class="sm muted">${status} <a class="link" href="${esc(fileUrl(S.project, prompt.mdFile))}" target="_blank" rel="noopener">Project notes</a></p>`;
  }

  /* The design used as a project's picture. */
  function face(project) {
    const made = project.groups.filter((g) => g.generations.length);
    const group = made.find((g) => g.implementationMockupId) || made[0];
    return group && ((group.implementationMockupId && hit(group.implementationMockupId)?.m) || baseOf(group) || sorted(latest(group))[0]);
  }
  function projectCard(p) {
    const m = face(p);
    const active = actives(p).length;
    const state = active ? `${active} in progress` : p.implementation.length ? "all sent to implementation" : "none active";
    const status = (to, text) => `<button class="btn quiet" data-status="${to}" data-pid="${esc(p.id)}">${text}</button>`;
    return `<article class="card proj"><button class="shot" data-project="${esc(p.id)}" aria-label="Open ${esc(p.name)}">${m ? `<span data-thumb="${m.id}"></span>` : `<div class="live"><span class="live-wait">No designs yet</span></div>`}</button>
      <div class="info"><h2>${esc(p.name)}</h2><p class="note">${esc(p.initialPrompt || "No description")}</p>
      <div class="meta"><span>${ago(p.lastActivityAt || p.createdAt)}</span><span>${plural(p.groups.length, "group")}, ${plural(p.mockupCount, "design")}</span><span>${state}</span></div>
      <div class="row"><button class="btn grow" data-project="${esc(p.id)}">Open</button>${p.status === "active" ? status("done", "Mark done") : ""}${p.status === "archived" ? status("active", "Unarchive") : status("archived", "Archive")}</div></div></article>`;
  }

  const refLine = (r) => (r ? `<b>${esc(label(r))}</b> · ${esc(r.why)}` : "None yet");
  const OUTDATED = `<div class="banner"><span class="grow">Mockup Hub was updated. Quit it from the tray icon and start it again to finish the update.</span></div>`;

  const SLOTS = {
    crumb: () => `<button data-do="projects">Projects</button>${S.route === "projects" ? "" : ` <span class="muted">/</span> ${esc(S.project.name)}`}`,

    /* projects */
    filters: () =>
      ["active", "done", "archived"]
        .map((s) => `<button data-filter="${s}" aria-pressed="${S.filter.has(s)}" class="${S.filter.has(s) ? "on" : ""}">${capital(s)} ${Hub.data.projects.filter((p) => p.status === s).length}</button>`)
        .join(""),
    projects() {
      const q = S.query.trim().toLowerCase();
      const list = Hub.data.projects
        .filter((p) => S.filter.has(p.status) && (!q || `${p.name} ${p.initialPrompt} ${p.groups.map((g) => g.name).join(" ")}`.toLowerCase().includes(q)))
        .sort((x, y) => String(y.lastActivityAt).localeCompare(String(x.lastActivityAt)));
      if (list.length) return list.map(projectCard).join("");
      if (!Hub.data.projects.length) return `<div class="empty"><b>No projects yet</b>Create one, then paste its prompt into your agent's chat.<button class="btn primary" data-do="newproject">New project</button></div>`;
      return `<div class="empty"><b>No projects match</b><button class="link" data-do="clearsearch">Clear search and filters</button></div>`;
    },

    /* one project */
    tabs() {
      const { project, group } = S;
      const list = actives();
      if (S.route === "group" && group && !list.includes(group)) list.unshift(group); // looking at a closed one
      const fresh = project.groups.filter((g) => g.unread).length;
      return `<nav class="tabs" aria-label="Groups">${list.map((g) => `<button class="tab ${g === group && S.route === "group" ? "on" : ""}" data-group="${esc(g.id)}">${esc(g.name)}</button>`).join("")}<button class="tab" data-do="groups">Manage groups${fresh ? ` (${fresh} with new designs)` : ""}</button><span class="grow"></span>${project.warnings.length ? `<button class="tab" data-do="warnings">${plural(project.warnings.length, "file warning")}</button>` : ""}<button class="tab ${S.route === "queue" ? "on" : ""}" data-do="queue">Implementation${project.implementation.length ? ` (${project.implementation.length})` : ""}</button></nav>`;
    },
    notices() {
      const { group } = S;
      const closed = S.route === "group" && group && (group.queuedForImplementation || group.hibernated);
      const queued = group?.queuedForImplementation;
      return `${Hub.outdated ? OUTDATED : ""}${closed ? `<div class="banner"><span class="grow">${queued ? "This group is finished and queued for implementation." : "This group is hibernated."}</span><button class="btn" data-restore="${esc(group.id)}">${queued ? "Reopen group" : "Restore group"}</button></div>` : ""}`;
    },
    waiting: () =>
      `<div class="empty"><b>Waiting for the first designs</b>${S.project.prompt && !S.project.prompt.consumed ? `Copy the prompt and paste it into your agent's chat.` : "Create the prompt, copy it, and paste it into your agent's chat."}</div>`,
    count() {
      const { mockups } = latest(S.group);
      const judged = mockups.filter((m) => m.verdict).length;
      return `${plural(mockups.length, "design")}, ${judged ? `${judged} judged` : "none judged yet"}`;
    },
    pills: (s) => pills(generation(S.group, Number(s.dataset.gen))),
    comparebutton(s) {
      const gen = generation(S.group, Number(s.dataset.gen));
      const ref = reference(S.group)?.m;
      const main = "main" in s.dataset;
      const others = gen.mockups.filter((m) => m !== ref).length;
      if (!others) return `<button class="btn ${main ? "big" : ""}" data-open="${ref.id}">Open full size</button>`;
      return `<button class="btn ${main ? "primary big" : ""}" data-comparegen="${gen.index}">Compare ${others > 1 ? `all ${others}` : "it"}${ref ? " with the reference" : ""}${gen === latest(S.group) ? "<kbd>C</kbd>" : ""}</button>`;
    },
    reference() {
      const r = reference(S.group);
      return `<article class="card ref">${r ? shot(r.m, "the reference") : `<div class="live"><span class="live-wait">No reference yet</span></div>`}<div class="info"><div class="line"><span class="tag r">Reference</span><p class="note grow">${refLine(r)}</p></div><div class="acts"><button class="btn grow" data-do="ref">${r ? "Change reference" : "Choose a reference"}</button></div></div></article>`;
    },
    info(s) {
      const h = hit(s.dataset.id);
      if (!h) return "";
      const { m } = h;
      const notes = m.messages.length + m.keeps.length;
      const text = esc(summary(m));
      return `<div class="line"><span class="letter">${esc(m.variant)}</span><p class="note grow" title="${text}">${text}</p>${notes ? `<span class="muted sm nowrap">${plural(notes, "note")}</span>` : ""}${reference(h.group)?.m === m ? `<span class="tag r">Reference</span>` : ""}</div><div class="acts">${verdicts(m)}${pickButton(h) || (m.winner ? `<span class="tag w">Winner</span>` : "")}</div>`;
    },
    side() {
      if (!S.showPrompt) return planner.sidebar(pills);
      return `<div class="sidein"><div class="sidebody" data-inner><button class="link" data-do="back">← Back to the plan</button><h2>Your prompt</h2>${promptPanel()}</div></div>`;
    },
    queue() {
      const { project } = S;
      const list = project.implementation;
      const left = actives().length;
      const head = `<div class="pagehead"><div class="grow"><h1>Implementation queue</h1><p class="muted">${list.length ? `${plural(list.length, "finished group")} in ${esc(project.name)}${left ? `, ${left} still in progress` : ""}` : esc(project.name)}</p></div>${list.length ? `<button class="btn primary big" data-do="implement">Create and copy implementation prompt</button>` : ""}</div>`;
      const prompt = S.showPrompt && project.prompt ? `<section class="card promptcard"><h2>Implementation prompt</h2>${promptPanel()}</section>` : "";
      const cards = list.map((x) => {
        const h = hit(x.mockupId);
        return `<article class="card">${shot(h.m, x.groupName)}<div class="info"><div class="line"><b class="grow title">${esc(x.groupName)}</b><span class="tag w">Final: ${esc(label(h))}</span></div><p class="note">${esc(summary(h.m))}</p><div class="acts"><button class="btn grow" data-group="${esc(x.groupId)}">See all ${plural(h.group.generations.length, "generation")}</button><button class="btn" data-restore="${esc(x.groupId)}">Reopen group</button></div></div></article>`;
      });
      return head + prompt + (cards.length ? `<div class="grid">${cards.join("")}</div>` : `<div class="empty"><b>Nothing here yet</b>When a group is finished, choose "Send to implementation" in its plan.</div>`);
    },

    /* compare */
    viewtop() {
      const name = S.view.ids ? plural(stage.designs.length, "chosen design") : S.view.index ? `Generation ${S.view.index}` : "Original";
      const seg = (kind, now, options) => options.map(([value, text]) => `<button data-${kind}="${value}" class="${now === value ? "on" : ""}" aria-pressed="${now === value}">${text}</button>`).join("");
      return `<div><button class="btn" data-do="leave">← Grid<kbd>Esc</kbd></button><b class="cut hide-s">${esc(S.group.name)} · ${name}</b><button class="btn quiet" data-do="choose">Choose designs</button></div>
        <span class="seg" title="V switches view">${seg("mode", stage.mode, [["beside", "Side by side"], ["all", "All at once"], ["full", "Full size"]])}</span>
        <div><span class="seg">${seg("device", stage.device, [["desktop", "Desktop"], ["mobile", "Mobile"]])}</span><span class="seg zoom"><button data-zoom="-1" aria-label="Zoom out" ${stage.zoom <= 1 ? "disabled" : ""}>−</button><span>${Math.round(stage.scale * 100)}%</span><button data-zoom="1" aria-label="Zoom in">+</button></span></div>`;
    },
    strip() {
      const at = stage.designs.indexOf(stage.focusId);
      const step = (n, sign, name, ok) => `<button class="btn" data-step="${n}" aria-label="${name} design" ${ok ? "" : "disabled"}>${sign}</button>`;
      const all = stage.designs.map((id) => hit(id).m);
      return `<span class="strip">${step(-1, "‹", "Previous", at > 0)}<span class="set">${all.map((m) => `<button class="${pillClass(m)} ${m.id === stage.focusId ? "now" : ""}" title="${pillTitle(m)}" data-focus="${m.id}">${m.baseline ? "Original" : esc(m.variant)}</button>`).join("")}</span>${step(1, "›", "Next", at < all.length - 1)}</span><span class="muted sm nowrap count">${all.filter((m) => m.verdict).length} of ${all.length} judged</span>`;
    },
    say() {
      const { m } = hit(stage.focusId);
      const name = m.baseline ? "the original" : esc(m.variant);
      const notes = m.messages.length + m.keeps.length;
      const placeholder = S.keepMode ? `What should stay from ${name}?` : stage.pin ? "Comment on the pinned spot" : `Say what you think of ${name}  (F)${notes ? `, ${plural(notes, "note")}` : ""}`;
      const changes = m.changes.length ? `<div><b>Changed:</b> ${esc(m.changes.join("; "))}</div>` : "";
      const said = (x) => `<div class="said"><span class="grow">${esc(x.text)}${x.pin ? ` <span class="muted">(pinned)</span>` : ""}</span><button type="button" class="link sm" data-torule="${esc(x.text)}">Make it a rule</button></div>`;
      const kept = (k) => `<div class="kept"><span class="grow"><b>Keep:</b> ${esc(k.label)}</span>${k.id.startsWith("new-") ? "" : `<button type="button" class="link sm" data-unkeep="${esc(k.id)}">Remove</button>`}</div>`;
      return `<div class="compose"><div class="details" data-inner><div class="muted">${esc(summary(m) || "No description from the agent")}${m.agent ? ` <span class="nowrap">(${esc(m.agent)})</span>` : ""}</div>${changes}${m.messages.map(said).join("")}${m.keeps.map(kept).join("")}</div>
        <div class="row"><button class="btn" type="submit">${S.keepMode ? "Keep it" : "Add comment"}</button><button class="btn ${stage.pinning || stage.pin ? "on" : ""}" type="button" data-do="pin">Pin to a spot</button><button class="btn quiet ${S.keepMode ? "on" : ""}" type="button" data-do="keep">Keep a feature</button></div></div>
        <input class="say" id="say" autocomplete="off" aria-label="Comment on ${name}" value="${esc(S.draft)}" placeholder="${placeholder}">`;
    },
    judge() {
      const h = hit(stage.focusId);
      const done = stage.designs.every((id) => hit(id).m.verdict);
      return `${tilesHaveVerdicts() ? "" : verdicts(h.m, true)}${pickButton(h, true)}${stage.mode === "all" ? refButton(h.m.id) : ""}<button class="btn ${done ? "primary" : "quiet"}" data-do="toplan">Plan next round</button>`;
    },
  };
  const IN_COMPARE = new Set(["viewtop", "strip", "say", "judge"]);

  /* ----------------------------------------------------------- rendering */

  document.body.insertAdjacentHTML(
    "afterbegin",
    `<div id="app"><header class="top"><button class="mark" data-do="projects" aria-label="All projects">MH</button>${slot("crumb", `class="crumb cut grow"`, "nav")}<button class="btn quiet" data-do="settings">Theme and shortcuts</button></header><main id="main" data-scroll></main></div>
    <section id="viewer" hidden aria-label="Compare">${slot("viewtop", `class="vtop"`, "header")}<div class="vstage" id="vstage"></div><footer class="dock">${slot("strip")}${slot("say", `id="sayform"`, "form")}${slot("judge")}</footer></section>
    <div class="toast" id="toast" role="status"></div>`
  );
  const main = $("#main");
  const viewer = $("#viewer");
  const sayForm = $("#sayform");

  const hydrate = (root) => $$("[data-thumb]", root).forEach((s) => s.replaceWith(Hub.thumb(hit(s.dataset.thumb).m)));

  /* A selector that finds the same control again after its slot was redrawn. */
  function address(node) {
    if (node.id) return `#${CSS.escape(node.id)}`;
    const attrs = [...node.attributes].filter((a) => a.name.startsWith("data-") || a.name === "name" || (a.name === "value" && /radio|checkbox/.test(node.type)));
    return attrs.length ? node.localName + attrs.map((a) => `[${a.name}="${CSS.escape(a.value)}"]`).join("") : null;
  }
  function redraw(box, html) {
    if (box._html === html) return;
    const active = box.contains(document.activeElement) ? document.activeElement : null;
    const back = active && address(active);
    const caret = active && /^(text|search|textarea)$/.test(active.type) ? [active.selectionStart, active.selectionEnd] : null;
    const scroll = $("[data-inner]", box)?.scrollTop;
    const typed = $$("[data-keep]", box).map((x) => x.value);
    const height = $("textarea", box)?.style.height;
    box.innerHTML = html;
    box._html = html;
    hydrate(box);
    if (height && $("textarea", box)) $("textarea", box).style.height = height;
    $$("[data-keep]", box).forEach((x, i) => typed[i] && (x.value = typed[i]));
    const inner = $("[data-inner]", box);
    if (inner && scroll) inner.scrollTop = scroll;
    const again = back && $(back, box);
    if (again) {
      again.focus({ preventScroll: true });
      if (caret) again.setSelectionRange(...caret);
    }
  }

  function paint() {
    for (const s of $$("[data-slot]")) {
      const name = s.dataset.slot;
      if (IN_COMPARE.has(name) && !S.view) continue;
      redraw(s, SLOTS[name](s));
    }
    for (const c of $$("[data-card]")) c.classList.toggle("win", Boolean(hit(c.dataset.card)?.m.winner));
    sayForm.classList.toggle("pinning", stage.pinning);
    const now = $(".strip .now");
    if (now) {
      const set = now.parentElement;
      set.scrollLeft += now.getBoundingClientRect().left - set.getBoundingClientRect().left - (set.clientWidth - now.offsetWidth) / 2;
    }
    saveAddress();
  }

  function draw() {
    document.title = Hub.data.title || "Mockup Hub";
    document.body.dataset.route = S.route;
    const key = [S.route, S.projectId, S.groupId].join("/");
    const same = draw.key === key;
    const html = S.route === "projects" ? projectsPage() : S.route === "queue" ? queuePage() : groupPage();
    if (!same || draw.html !== html) {
      const tops = scrollers().map((s) => s.scrollTop);
      main.innerHTML = html;
      hydrate(main);
      if ($("#search")) $("#search").value = S.query;
      draw.key = key;
      draw.html = html;
      paint();
      fit();
      scrollers().forEach((s, i) => (s.scrollTop = same ? tops[i] || 0 : 0));
    } else paint();
  }

  /* Biggest previews that still put the reference and every new design on one screen. */
  function fit() {
    const box = $(".two > .stage");
    const grid = box && $(".grid", box);
    if (!grid) return;
    const GAP = 14;
    const INFO = 96; // height under each preview
    const MIN = 300;
    const style = getComputedStyle(box);
    const W = box.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    const H = box.clientHeight - (grid.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop) - 8;
    const width = (cols) => (W - GAP * (cols - 1)) / cols;
    const height = (cols) => {
      const rows = Math.ceil(grid.children.length / cols);
      return rows * (width(cols) * 0.625 + INFO) + GAP * (rows - 1);
    };
    let cols = 2;
    while (width(cols + 1) >= MIN && height(cols) > H) cols++;
    box.style.setProperty("--cols", cols);
  }
  addEventListener("resize", fit);

  /* ------------------------------------------------------------- address */

  /* #/<project>/<group>/<open design>, #/<project>/__implementation, #/__projects */
  function saveAddress() {
    const parts = S.route === "projects" ? [PROJECTS] : [S.projectId, S.route === "queue" ? QUEUE : S.groupId, S.view && stage.focusId].filter(Boolean);
    const hash = `#/${parts.map(encodeURIComponent).join("/")}`;
    const mode = S.view ? stage.mode : null;
    if (location.hash !== hash || (history.state?.mode ?? null) !== mode) history.replaceState({ mode }, "", hash);
    if (S.projectId && S.route !== "projects") store.set("project", S.projectId);
    if (S.route === "group") store.set("group", S.groupId);
  }

  function readAddress() {
    const [wanted, groupId, mockupId] = location.hash
      .replace(/^#\/?/, "")
      .split("/")
      .map((x) => {
        try {
          return decodeURIComponent(x);
        } catch {
          return x;
        }
      });
    const project = wanted !== PROJECTS && (Hub.project(wanted) || (!wanted && Hub.project(store.get("project"))));
    closeView();
    if (!project) {
      S.route = "projects";
      return draw();
    }
    setProject(project);
    const group = project.groups.find((g) => g.id === groupId) || (!groupId && actives(project).find((g) => g.id === store.get("group")));
    if (groupId === QUEUE) S.route = "queue";
    else if (group) {
      S.groupId = group.id; // also a closed one, to look back at it
      S.route = "group";
    }
    const h = mockupId && hit(mockupId);
    draw();
    if (h && h.project === project) compare(h.gen.index, h.m.id, history.state?.mode || "full");
  }
  addEventListener("hashchange", readAddress);

  /* Go to a project's first open group, or to its queue when all are closed. */
  function setProject(project) {
    S.projectId = project.id;
    S.groupId = actives(project)[0]?.id || null;
    S.route = S.groupId ? "group" : "queue";
    S.showPrompt = false;
    S.json = null;
    S.error = "";
  }
  function openGroup(id) {
    closeView();
    S.groupId = id;
    S.route = "group";
    S.showPrompt = false;
    S.error = "";
    draw();
  }

  /* ------------------------------------------------------------- compare */

  const stage = new Hub.Stage($("#vstage"), {
    head: paneHead,
    onKey: keys,
    onChange(what) {
      paint();
      if (what === "pin") $("#say").focus();
    },
  });
  if (store.get("mobile") === "1") stage.device = "mobile";

  /* The reference is already on the left, so it is left out unless it was opened itself. */
  function designIds(focus) {
    const ref = reference(S.group)?.m.id;
    const all = (S.view.ids || sorted(generation(S.group, S.view.index)).map((m) => m.id)).filter(hit);
    const rest = all.filter((id) => id !== ref || id === focus);
    return rest.length ? rest : all;
  }

  function compare(index, focus, mode, ids = null) {
    closePop();
    document.activeElement?.blur();
    S.view = { index, ids };
    S.draft = "";
    S.keepMode = false;
    viewer.hidden = false;
    document.body.classList.add("comparing");
    stage.open({ designs: designIds(focus), ref: reference(S.group)?.m.id || null, focus, mode: mode || stage.mode });
    paint();
  }
  function closeView() {
    closePop();
    if (!S.view) return;
    stage.close();
    viewer.hidden = true;
    document.body.classList.remove("comparing");
    sayForm.classList.remove("open");
    S.view = null;
    S.keepMode = false;
    S.draft = "";
  }
  function leave() {
    closeView();
    draw();
    refresh();
  }

  /* After the reference or the data changed. */
  function updateView() {
    const at = stage.designs.indexOf(stage.focusId);
    const ids = S.group && (S.view.ids || generation(S.group, S.view.index)) ? designIds() : [];
    if (!ids.length) return closeView();
    const ref = reference(S.group)?.m.id || null;
    if (ref !== stage.ref || (ref && hit(ref).m.src !== stage.cells.get("ref")?.src)) stage.setRef(ref);
    const stale = ids.some((id) => hit(id).m.src !== stage.cells.get(`d:${id}`)?.src);
    if (stale || ids.join() !== stage.designs.join()) stage.setDesigns(ids, ids[Math.min(Math.max(at, 0), ids.length - 1)]);
    stage.heads();
  }

  /* In "All at once", verdicts sit on the tiles when there is room, else in the dock. Never both. */
  function tilesHaveVerdicts(width = stage.cells.get(`d:${stage.focusId}`)?.width) {
    return stage.mode === "all" && width >= 330;
  }

  function paneHead(c, s) {
    const h = hit(c.id);
    const { m } = h;
    if (c.key === "ref") return `<span class="tag r">Reference</span><b class="cut">${esc(label(h))}</b><span class="grow"></span><button class="btn" data-do="ref">Change</button>`;
    if (c.key === "ref2") return `<span class="tag r">Reference</span><b class="cut">${esc(label(h))}, in place of ${esc(hit(s.focusId)?.m.variant)}</b>`;
    const name = `<span class="letter">${esc(m.baseline ? "Original" : m.variant)}</span>${S.view?.ids ? `<span class="muted sm nowrap">Gen ${h.gen.index}</span>` : ""}${m.winner ? `<span class="tag w">Winner</span>` : ""}`;
    if (s.mode === "all") return name + (tilesHaveVerdicts(c.width) ? verdicts(m) : `<span class="grow"></span>${verdictWord(m) || `<span class="sm muted">Not judged</span>`}`);
    const text = esc(summary(m));
    const fade = s.mode === "full" && s.ref ? `<label class="sm row">Fade in reference <input type="range" min="0" max="1" step=".02" value="${s.blend}" data-blend></label>` : "";
    const hold = s.ref ? `<button class="btn" data-hold>Hold for reference<kbd>Space</kbd></button>` : "";
    return `${name}<span class="muted sm cut grow" title="${text}">${text}</span>${fade}${hold}${refButton(m.id)}`;
  }

  function makeReference(id) {
    act.reference(id);
    toast(`${label(hit(id))} is now the reference`);
  }

  /* Hold Space over a card: one reference frame is laid over it. It loads once, so the swap is instant. */
  let overCard = null;
  let spaceHeld = false;
  function flipCard() {
    const box = $(".flipper");
    const r = box && S.group && reference(S.group);
    if (!r || Hub.nested) return;
    const live = overCard?.isConnected && overCard.dataset.card !== r.m.id && $(".live", overCard);
    if (!live) return box.classList.remove("on");
    if (box.dataset.src !== r.m.src) {
      box.dataset.src = r.m.src;
      box.innerHTML = `<iframe tabindex="-1" aria-hidden="true" title="Reference"></iframe><span class="tag r">Reference, ${esc(label(r))}</span>`;
      box.firstChild.src = r.m.src;
    }
    const at = live.getBoundingClientRect();
    const from = box.parentElement.getBoundingClientRect();
    Object.assign(box.style, { left: `${at.left - from.left + box.parentElement.scrollLeft}px`, top: `${at.top - from.top + box.parentElement.scrollTop}px`, width: `${at.width}px`, height: `${at.height}px` });
    box.firstChild.style.transform = `scale(${at.width / 1440})`;
    box.classList.toggle("on", spaceHeld);
  }
  function holdSpace(on) {
    if (on === spaceHeld) return;
    spaceHeld = on;
    flipCard();
  }

  /* ------------------------------------------------------------ popovers */

  let pop = null; // { box, at }
  function closePop() {
    pop?.box.remove();
    pop = null;
  }
  function popover(at, html, wide) {
    closePop();
    const box = el(`<div class="pop ${wide ? "wide" : ""}" role="dialog">${html}</div>`);
    document.body.append(box);
    pop = { box, at };
    const r = at.getBoundingClientRect();
    const place = () => {
      const { offsetWidth: w, offsetHeight: h } = box;
      const below = r.bottom + 8;
      const top = below + h > innerHeight ? Math.min(r.top - h - 8, innerHeight - h - 10) : below;
      box.style.left = `${Math.max(10, Math.min(r.left, innerWidth - w - 10))}px`;
      box.style.top = `${Math.max(10, top)}px`;
    };
    place();
    new ResizeObserver(() => box.getBoundingClientRect().bottom > innerHeight - 10 && (box.style.top = `${Math.max(10, innerHeight - box.offsetHeight - 10)}px`)).observe(box);
    $("input:not([type=checkbox]):not([type=radio]):not([type=color]):not([type=range]), textarea", box)?.focus();
  }

  const optionText = (m) => `<b>${m.baseline ? "" : esc(m.variant)}</b><span class="grow cut sm">${m.baseline ? "The original app" : esc(summary(m))}</span>${m.winner ? `<span class="tag w">Winner</span>` : verdictWord(m)}`;
  const tick = (chosen) => (m) => `<label class="opt"><input type="checkbox" name="pick" value="${m.id}" ${chosen.includes(m.id) ? "checked" : ""}>${optionText(m)}</label>`;
  const options = (group, row) => `${group.baseline ? `<h4>Original</h4>${row(group.baseline)}` : ""}${group.generations.slice().reverse().map((g) => `<h4>Generation ${g.index}</h4>${sorted(g).map(row).join("")}`).join("")}`;
  function pickDesigns({ form, title, line, button, chosen = [], extra = "", others = true }) {
    const more = others ? S.project.groups.filter((g) => g !== S.group && g.generations.length) : [];
    return `<form data-form="${form}"><h3>${title}</h3><p class="muted sm">${line}</p>${options(S.group, tick(chosen))}${more.map((g) => `<details><summary>${esc(g.name)}</summary>${options(g, tick(chosen))}</details>`).join("")}<div class="row popfoot">${extra}<button class="btn primary grow">${button}</button></div></form>`;
  }

  const SHORTCUTS = [["C", "Compare the newest generation"], ["← →", "Previous, next design"], ["1 2 3", "Reject, Maybe, Strong"], ["Space", "Hold to see the reference"], ["P", "Pick winner"], ["R", "Use as reference"], ["F", "Write a comment"], ["A", "Pin to a spot"], ["K", "Keep a feature"], ["V", "Switch view"], ["M", "Desktop or mobile"], ["+ −", "Zoom"], ["N", "Plan next round"], ["Esc", "Back"], ["?", "This panel"]];

  const POPS = {
    ref(at) {
      const now = reference(S.group)?.m.id;
      popover(at, `<h3>Compare against</h3><p class="muted sm">Stays pinned until you change it.</p>${options(S.group, (m) => `<button class="opt ${m.id === now ? "on" : ""}" data-setref="${m.id}">${optionText(m)}</button>`)}`);
    },
    choose: (at) => popover(at, pickDesigns({ form: "compare", title: "Choose designs to compare", line: "Any generation. They all compare with the reference.", button: "Compare chosen", chosen: stage.designs, others: false })),
    sources: (at) => popover(at, pickDesigns({ form: "sources", title: "Designs to mix", line: "Any generation or group.", button: "Use these", chosen: planner.plan().sources })),
    fork: (at) => popover(at, pickDesigns({ form: "fork", title: "New group from designs", line: "Its first round starts from the designs you tick.", button: "Create group", extra: `<input class="say" name="name" placeholder="Group name" aria-label="Group name" required autocomplete="off">` })),
    settings(at) {
      const { id, custom: c } = Theme;
      const range = (name, text, min, max, step) => `<label>${text}<input type="range" data-custom="${name}" min="${min}" max="${max}" step="${step}" value="${c[name]}"></label>`;
      popover(
        at,
        `<h3>Theme</h3><div class="themes">${Theme.list.map((t) => `<button class="opt ${id === t.id ? "on" : ""}" data-theme-id="${t.id}"><span class="dot" style="background:${t.swatch || c.accent}"></span>${t.name}</button>`).join("")}</div>
        ${id === "custom" ? `<div class="form sect"><label>Accent<input type="color" data-custom="accent" value="${c.accent}"></label><label>Mode<select data-custom="mode">${["dark", "light"].map((m) => `<option value="${m}" ${c.mode === m ? "selected" : ""}>${capital(m)}</option>`).join("")}</select></label>${range("hueShift", "Hue shift", -60, 60, 1)}${range("saturation", "Saturation", 0.4, 1.6, 0.05)}${range("brightness", "Brightness", 0.75, 1.25, 0.05)}</div>` : ""}
        <h3 class="sect">Shortcuts</h3><div class="keys">${SHORTCUTS.map(([k, text]) => `<b>${k}</b><span>${text}</span>`).join("")}</div><button class="btn full" data-do="scan">Rescan project files</button>`
      );
    },
    groups(at) {
      const { project, group } = S;
      const off = project.groups.filter((g) => g.hibernated || g.queuedForImplementation);
      const mergeable = project.groups.filter((g) => baseOf(g) || g.implementationMockupId);
      const here = S.route === "group" ? group : null;
      popover(
        at,
        `<h3>Groups</h3><form class="row sect" data-form="group"><input class="say" name="name" placeholder="New group name" aria-label="New group name" autocomplete="off"><button class="btn primary">Add</button></form>
        ${here && actives().includes(here) ? `<button class="btn full" data-hibernate="${esc(here.id)}">Hibernate ${esc(here.name)}</button>` : ""}${here && allOf(here).length ? `<button class="btn full" data-do="fork">New group from chosen designs</button>` : ""}
        ${off.length ? `<h4>Not active</h4>${off.map((g) => `<div class="opt"><button class="link grow cut" data-group="${esc(g.id)}">${esc(g.name)}</button><span class="muted sm">${g.unread ? "new designs" : g.queuedForImplementation ? "queued" : "hibernated"}</span><button class="btn" data-restore="${esc(g.id)}">${g.queuedForImplementation ? "Reopen" : "Restore"}</button></div>`).join("")}` : ""}
        ${mergeable.length > 1 ? `<h4>Merge groups into a new one</h4><form class="form" data-form="merge"><div class="checks">${mergeable.map((g) => `<label><input type="checkbox" name="group" value="${esc(g.id)}"><span>${esc(g.name)}</span></label>`).join("")}</div><input name="name" placeholder="Name of the merged group" aria-label="Name of the merged group" autocomplete="off"><button class="btn">Merge winners</button></form>` : ""}`
      );
    },
    finish(at) {
      const list = sorted(latest(S.group));
      const best = baseOf(S.group) || list.find((m) => m.verdict === "strong") || list[0];
      popover(at, `<form data-form="finish"><h3>Send ${esc(S.group.name)} to implementation</h3><p class="muted sm">This closes the group. You can reopen it later.</p><h4>Final design</h4>${list.map((m) => `<label class="opt"><input type="radio" name="final" value="${m.id}" ${m === best ? "checked" : ""}>${optionText(m)}</label>`).join("")}<button class="btn primary full">Send to implementation</button></form>`);
    },
    newproject: (at) =>
      popover(
        at,
        `<form class="form" data-form="project"><h3>New project</h3><label>Name<input name="name" required placeholder="Note app redesign" autocomplete="off"></label><label>Groups, separated by commas<input name="groups" required placeholder="Sidebar, Settings, Editor" autocomplete="off"></label><label>What do you want?<textarea name="prompt" placeholder="Redesign the main screens"></textarea></label><label>App folder (optional)<input name="app" placeholder="D:\\coding\\my-app" autocomplete="off"></label><label>Designs per group<select name="count">${Plan.COUNTS.map((n) => `<option ${n === 4 ? "selected" : ""}>${n}</option>`).join("")}</select></label><button class="btn primary big">Create project</button></form>`,
        true
      ),
    warnings: (at) => popover(at, `<h3>File warnings</h3>${S.project.warnings.map((w) => `<p class="sm warning">${esc(w.message)}</p>`).join("")}`, true),
  };
  function openPop(name, at) {
    // A popover opened from inside another one hangs from the same button.
    POPS[name](pop?.box.contains(at) ? pop.at : at);
  }

  /* --------------------------------------------- actions that wait for the server */

  let busy = false;
  /* Runs one at a time, so a double click can't do it twice. Errors are already shown. */
  async function once(work) {
    if (busy) return;
    busy = true;
    try {
      await work();
    } catch {
    } finally {
      busy = false;
    }
  }

  async function copyPrompt(before = "") {
    const ok = await copy(S.project.prompt.prompt);
    toast(`${before}${ok ? "Prompt copied. Paste it to your agent" : "Couldn't copy. Select the text instead"}`);
  }

  const createPrompt = () =>
    once(async () => {
      S.error = planner.problem();
      if (S.error) return paint();
      const body = planner.request();
      const result = await act.iterate(S.project, body);
      await Hub.idle();
      planner.markSent(body);
      S.showPrompt = true;
      S.json = null;
      draw();
      await copyPrompt(result.reused ? "Same plan as before. " : result.overwrote ? `Iteration ${result.iteration} updated. ` : "");
    });

  const createImplementation = () =>
    once(async () => {
      await act.implement(S.project);
      await Hub.idle();
      S.showPrompt = true;
      S.json = null;
      draw();
      await copyPrompt();
    });

  const createProject = (body) =>
    once(async () => {
      const before = new Set(Hub.data.projects.map((p) => p.id));
      await act.createProject(body);
      await Hub.idle();
      closePop();
      setProject(Hub.data.projects.find((p) => !before.has(p.id)));
      S.showPrompt = Boolean(S.group);
      draw();
      await copyPrompt("Project created. ");
    });

  const createGroup = (name, sources) =>
    once(async () => {
      const before = new Set(S.project.groups.map((g) => g.id));
      await act.addGroup(S.project, name, sources);
      await Hub.idle();
      const made = S.project.groups.find((g) => !before.has(g.id));
      if (made) openGroup(made.id);
      else toast("A group with that name already exists");
    });

  /* hibernate, restore, queue, unqueue; then go where that leaves you. */
  const moveGroup = (id, action, body, text) =>
    once(async () => {
      const group = S.project.groups.find((g) => g.id === id);
      await act.group(group, action, body);
      await Hub.idle();
      closeView();
      if (action === "restore") openGroup(id);
      else if (action === "queue") {
        S.route = "queue";
        S.showPrompt = false;
        draw();
      } else {
        setProject(S.project);
        draw();
      }
      toast(`${group.name} ${text}`);
    });

  async function toggleJson() {
    if (S.json !== null) S.json = null;
    else {
      try {
        const res = await fetch(fileUrl(S.project, S.project.prompt.file));
        if (!res.ok) throw new Error();
        S.json = await res.text();
      } catch {
        return toast("Couldn't read the JSON file");
      }
    }
    paint();
  }

  function sendComment() {
    const text = S.draft.trim();
    const id = stage.focusId;
    if (!text) return;
    const { pin } = stage;
    const keep = S.keepMode;
    stage.pin = null;
    S.keepMode = false;
    S.draft = "";
    $("#say").blur();
    sayForm.classList.remove("open");
    const sent = keep ? act.keep(id, text, pin) : act.comment(id, text, pin);
    toast(keep ? "Kept" : `Comment added to ${hit(id).m.baseline ? "the original" : hit(id).m.variant}`);
    sent.catch(() => {
      // Nothing typed is lost when saving fails.
      if (!S.view || stage.focusId !== id || S.draft) return;
      S.draft = text;
      S.keepMode = keep;
      paint();
    });
  }

  function setPinning(on) {
    stage.pin = null;
    stage.setPinning(on);
    stage.heads();
    paint();
  }

  /* -------------------------------------------------------------- events */

  const DO = {
    projects() {
      closeView();
      S.route = "projects";
      draw();
    },
    queue() {
      closeView();
      S.route = "queue";
      S.showPrompt = false;
      draw();
    },
    leave,
    create: createPrompt,
    implement: createImplementation,
    toplan() {
      S.showPrompt = false;
      leave();
      $("[data-plan=note]")?.focus({ preventScroll: true });
    },
    showprompt() {
      S.showPrompt = true;
      S.json = null;
      paint();
    },
    back() {
      S.showPrompt = false;
      paint();
    },
    json: toggleJson,
    copy: () => copyPrompt(),
    pin() {
      const on = !(stage.pinning || stage.pin);
      setPinning(on);
      if (on) toast("Click a spot, or drag over an area");
    },
    keep() {
      S.keepMode = !S.keepMode;
      paint();
      $("#say").focus();
    },
    clearsearch() {
      S.query = "";
      S.filter = new Set(["active", "done", "archived"]);
      $("#search").value = "";
      paint();
    },
    scan: () =>
      once(async () => {
        closePop();
        const { counts } = await act.scan();
        toast(`Files scanned: ${plural(counts.mockups, "design")}`);
      }),
  };

  /* Buttons, by their data attribute. */
  const ON = {
    verdict: (v, d) => act.verdict(d.id, v),
    pick: (id) => act.pick(id),
    makeref: makeReference,
    setref(id) {
      closePop();
      makeReference(id);
    },
    unkeep: (id) => act.unkeep(stage.focusId, id),
    torule: (text) =>
      once(async () => {
        await act.addRule(S.project, text, null);
        toast("Added as a rule for every group");
      }),
    open(id) {
      const h = hit(id);
      S.groupId = h.group.id;
      compare(h.gen.index, id, "full");
    },
    comparegen: (index) => compare(Number(index), null, "beside"),
    toggle(index) {
      const key = `${S.group.key}/${index}`;
      S.open.has(key) ? S.open.delete(key) : S.open.add(key);
      toggleOlder(index, S.open.has(key));
    },
    focus: (id) => stage.focus(id),
    step: (n) => stage.step(Number(n)),
    mode: (mode) => stage.setMode(mode),
    device: setDevice,
    zoom: (n) => stage.setZoom(n > 0 ? stage.zoom * 1.25 : stage.zoom / 1.25),
    themeId(id) {
      Theme.set(id);
      POPS.settings(pop.at);
    },
    group: openGroup,
    project(id) {
      setProject(Hub.project(id));
      draw();
    },
    restore: (id) => moveGroup(id, "restore", {}, "is active again"),
    hibernate: (id) => moveGroup(id, "hibernate", {}, "hibernated. Restore it under Manage groups"),
    filter(status) {
      S.filter.has(status) ? S.filter.delete(status) : S.filter.add(status);
      store.set("indexFilter", JSON.stringify([...S.filter]));
      paint();
    },
    status: (status, d) =>
      once(async () => {
        await act.status(Hub.project(d.pid), status);
        toast(`Marked ${status}`);
      }),
    unrule: (id) => once(() => act.removeRule(S.project, id)),
    do(name, d, t) {
      if (POPS[name]) openPop(name, t);
      else DO[name]();
    },
  };

  function setDevice(device) {
    store.set("mobile", device === "mobile" ? "1" : "0");
    stage.setDevice(device);
  }

  /* Unfold one generation without redrawing the page, which would reload every preview. */
  function toggleOlder(index, open) {
    const button = $(`[data-toggle="${index}"]`);
    const box = button.closest(".older");
    button.setAttribute("aria-expanded", open);
    button.firstElementChild.textContent = open ? "▾" : "▸";
    if (open) {
      box.insertAdjacentHTML("beforeend", `<div class="grid">${sorted(generation(S.group, Number(index))).map(card).join("")}</div>`);
      hydrate(box);
      paint();
    } else $(".grid", box).remove();
    draw.html = groupPage();
  }

  document.addEventListener("click", (e) => {
    if (e.detail > 0 && e.target.closest(".from label:not(.off)")) {
      // A mouse choice folds the list. The arrow keys keep it open.
      setTimeout(() => {
        planner.closeStart();
        paint();
      });
    }
    const t = e.target.closest("button");
    if (pop && !pop.box.contains(e.target)) {
      const again = t === pop.at;
      closePop();
      if (again) return;
    }
    if (!t || t.disabled) return;
    // Let go of the button, so Space shows the reference instead of pressing it again.
    if (e.detail > 0 && t.closest(".card, #viewer")) t.blur();
    const d = t.dataset;
    if (planner.click(t, d)) {
      paint();
      if ("start" in d) $(".from input:checked")?.focus();
      if ("each" in d) $(".ideas")?.scrollIntoView({ block: "nearest" });
      return;
    }
    const name = Object.keys(ON).find((k) => k in d);
    if (name) ON[name](d[name], d, t);
  });

  document.addEventListener("submit", (e) => {
    e.preventDefault();
    const f = e.target;
    if (f === sayForm) return sendComment();
    const data = new FormData(f);
    const text = (key) => String(data.get(key) || "").trim();
    const picks = data.getAll("pick");
    const name = text("name");
    const FORMS = {
      rule: () =>
        text("text") &&
        once(async () => {
          const rule = text("text");
          const group = data.get("scope") || null;
          f.elements.text.value = "";
          try {
            await act.addRule(S.project, rule, group);
          } catch {
            const box = $(".ruleform [name=text]");
            if (box && !box.value) box.value = rule;
          }
        }),
      sources() {
        planner.plan().sources = picks;
        closePop();
        paint();
      },
      compare() {
        if (!picks.length) return toast("Tick at least one design");
        compare(hit(picks[0]).gen.index, null, stage.mode === "full" ? "beside" : stage.mode, picks);
      },
      group: () => name && createGroup(name),
      fork: () => (picks.length ? createGroup(name, picks) : toast("Tick at least one design")),
      merge() {
        const groups = data.getAll("group").map((id) => S.project.groups.find((g) => g.id === id));
        if (groups.length < 2) return toast("Tick at least two groups");
        createGroup(name || groups.map((g) => g.name).join(" + "), groups.map((g) => g.implementationMockupId || baseOf(g).id));
      },
      finish: () => moveGroup(S.groupId, "queue", { mockupId: data.get("final") }, "sent to implementation"),
      project: () => createProject({ name, groups: text("groups"), initialPrompt: text("prompt"), appPath: text("app"), variantCount: Number(data.get("count")) }),
    };
    FORMS[f.dataset.form]();
  });

  let searchTimer = 0;
  document.addEventListener("input", (e) => {
    const t = e.target;
    const d = t.dataset;
    if (planner.input(t, d)) return;
    if (t.id === "say") S.draft = t.value;
    else if (t.id === "search") {
      S.query = t.value;
      clearTimeout(searchTimer);
      searchTimer = setTimeout(paint, 120);
    } else if ("blend" in d) stage.setBlend(Number(t.value));
    else if (d.custom) Theme.setCustom({ [d.custom]: t.type === "range" ? Number(t.value) : t.value });
  });
  document.addEventListener("change", (e) => planner.change(e.target, e.target.dataset) && paint());
  document.addEventListener("toggle", (e) => "more" in (e.target.dataset || {}) && planner.setMore(e.target.open), true);

  /* The comment box stays open until you send, press Esc, or click elsewhere. */
  document.addEventListener("focusin", (e) => e.target.id === "say" && sayForm.classList.add("open"));
  document.addEventListener(
    "pointerdown",
    (e) => {
      if (!e.target.closest("#sayform")) sayForm.classList.remove("open");
      if (e.target.closest("[data-hold]")) {
        e.preventDefault();
        stage.flip(true);
      }
    },
    true
  );
  addEventListener("pointerup", () => stage.flip(false));
  addEventListener("blur", () => {
    holdSpace(false);
    if (document.activeElement?.tagName === "IFRAME") sayForm.classList.remove("open");
    else stage.flip(false);
  });
  document.addEventListener("mouseover", (e) => {
    const c = e.target.closest?.(".stage .card[data-card]") || null;
    if (c === overCard) return;
    overCard = c;
    flipCard();
  });

  /* ---------------------------------------------------------------- keys */

  const MODES = ["beside", "all", "full"];
  const isTyping = (t) => (/^(INPUT|TEXTAREA|SELECT)$/.test(t?.tagName) && !["range", "radio", "checkbox"].includes(t.type)) || t?.isContentEditable;
  const KEYS = {
    arrowright: () => stage.step(1),
    arrowleft: () => stage.step(-1),
    1: () => act.verdict(stage.focusId, "reject"),
    2: () => act.verdict(stage.focusId, "maybe"),
    3: () => act.verdict(stage.focusId, "strong"),
    p: () => (isNewest(hit(stage.focusId)) ? act.pick(stage.focusId) : toast("Winners come from the newest generation. Press R to use this as the reference")),
    r: () => makeReference(stage.focusId),
    f: () => $("#say").focus(),
    k() {
      S.keepMode = true;
      paint();
      $("#say").focus();
    },
    a: () => DO.pin(),
    v: () => stage.setMode(MODES[(MODES.indexOf(stage.mode) + 1) % MODES.length]),
    m: () => setDevice(stage.device === "desktop" ? "mobile" : "desktop"),
    n: () => DO.toplan(),
    "+": () => stage.setZoom(stage.zoom * 1.25),
    "=": () => stage.setZoom(stage.zoom * 1.25),
    "-": () => stage.setZoom(stage.zoom / 1.25),
    escape: () => (stage.pinning || stage.pin ? setPinning(false) : leave()),
  };

  /* Also called for keys pressed inside a mockup, so they work wherever the focus is. */
  function keys(e, down) {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const k = e.key.toLowerCase();
    if (k === " " && !down) {
      holdSpace(false);
      stage.flip(false);
    }
    if (k === "escape" && down) sayForm.classList.remove("open");
    if (isTyping(e.target)) {
      if (!down || k !== "escape") return;
      e.target.blur();
      if (pop) closePop();
      else if (S.keepMode) {
        S.keepMode = false;
        paint();
      }
      e.stopPropagation();
      return;
    }
    if (pop) {
      if (down && k === "escape") closePop();
      return;
    }
    if (down && k === "?") return openPop("settings", $("[data-do=settings]"));
    const inFrame = e.view !== window;
    const onControl = !inFrame && document.activeElement?.closest("button, input, summary, a");
    if (!S.view) {
      if (S.route !== "group" || !down) return;
      if (k === "c" && latest(S.group)) {
        e.preventDefault();
        compare(latest(S.group).index, null, "beside");
      } else if (k === " " && overCard && !onControl) {
        e.preventDefault();
        if (!e.repeat) holdSpace(true);
      }
      return;
    }
    if (k === " ") {
      if (onControl) return;
      e.preventDefault();
      if (!e.repeat) stage.flip(down);
    } else if (down && KEYS[k] && !(k.startsWith("arrow") && document.activeElement?.type === "range")) {
      e.preventDefault();
      e.stopPropagation();
      KEYS[k]();
    }
  }
  addEventListener("keydown", (e) => keys(e, true), true);
  addEventListener("keyup", (e) => keys(e, false), true);
  document.addEventListener("keydown", (e) => {
    const i = e.key === "Enter" && e.target.dataset?.idea;
    if (!i) return;
    e.preventDefault();
    const next = $(`[data-idea="${Number(i) + 1}"]`);
    next ? next.select() : e.target.blur();
  });

  /* ---------------------------------------------------------- live updates */

  let known = null; // newest generation of the group on screen
  let ready = false; // the address is read once the first data is in
  function onData() {
    if (!ready) return;
    if (S.route !== "projects" && !S.project) {
      closeView();
      S.route = "projects";
    } else if (S.route === "group" && !S.group) {
      closeView();
      setProject(S.project);
    }
    if (S.route === "group") {
      const now = { key: S.group.key, gen: Plan.genOf(S.group) };
      if (known?.key === now.key && now.gen > known.gen) {
        S.showPrompt = false;
        const r = reference(S.group);
        toast(`Generation ${now.gen} arrived.${r?.pinned ? ` Your reference is still ${label(r)}` : ""}`);
      }
      known = now;
    }
    if (S.view) updateView();
    draw();
  }
  Hub.on((what, detail) => {
    if (what === "data") onData();
    else if (what === "error") toast(detail);
    else {
      if (S.view) updateView();
      paint();
      if (what === "reference") flipCard();
    }
  });

  let offline = false;
  async function refresh(first) {
    try {
      await Hub.refresh();
      offline = false;
    } catch {
      if (first) main.innerHTML = `<div class="empty"><b>Can't reach the hub</b>Trying again every few seconds.</div>`;
      else if (!offline) toast("Can't reach the hub. Trying again every few seconds");
      offline = true;
    }
  }
  setInterval(() => {
    if (!Hub.data.projects) return start();
    if (!document.hidden && !S.view && !isTyping(document.activeElement)) refresh();
  }, 3500);
  document.addEventListener("visibilitychange", () => !document.hidden && Hub.data.projects && !isTyping(document.activeElement) && refresh());

  let started = false;
  async function start() {
    if (started) return;
    started = true;
    await refresh(true);
    if (!Hub.data.projects) return void (started = false);
    ready = true;
    readAddress();
  }
  window.app = { S, stage, planner };
  start();
})();
