/* Data from the hub, changes sent back to it, and the live previews in the grid. */
window.Hub = (() => {
  // The page needs this server version (API_VERSION in lib/store.mjs).
  const NEEDS_API = 4;
  let depth = 0;
  try {
    for (let w = window; w !== w.parent; w = w.parent) depth++;
  } catch {}
  const nested = depth >= 2; // a hub inside a hub inside the hub: stop loading frames

  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const el = (html) => {
    const t = document.createElement("template");
    t.innerHTML = html.trim();
    return t.content.firstElementChild;
  };
  const enc = encodeURIComponent;
  const listeners = new Set();
  const emit = (what, detail) => listeners.forEach((f) => f(what, detail));

  /* ----------------------------------------------------------------- data */

  let data = {}; // no projects until the first answer
  let signature = "";
  const index = new Map(); // mockup id -> { project, group, gen, m }

  const signatureOf = (snap) => JSON.stringify(snap);

  function apply(snap) {
    // Action replies carry extra fields (json, iteration…); keep only the snapshot.
    data = { title: snap.title, port: snap.port, api: snap.api, projects: snap.projects, counts: snap.counts };
    signature = signatureOf(data);
    index.clear();
    for (const project of data.projects) {
      for (const group of project.groups) {
        const gens = group.baseline ? [{ index: 0, mockups: [group.baseline] }, ...group.generations] : group.generations;
        for (const gen of gens) {
          for (const m of gen.mockups) {
            m.src = `${m.url}?v=${Date.parse(m.createdAt) || 0}`; // registering a file again reloads it
            index.set(m.id, { project, group, gen, m });
          }
        }
      }
    }
    emit("data");
  }

  async function api(path, { method = "GET", body } = {}) {
    const res = await fetch(path, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json.error || `The hub answered ${res.status}`);
    return json;
  }

  /* Changes go out one at a time, in order. The page shows them straight away and
     takes over the server's state once the last one is saved. */
  let pending = 0;
  let sent = 0;
  let failed = false;
  let chain = Promise.resolve();
  function send(path, body = {}, method = "POST") {
    pending++;
    sent++;
    const run = async () => {
      let snap = null;
      let error = null;
      try {
        snap = await api(path, { method, body });
      } catch (e) {
        error = e;
        failed = true;
      }
      pending--;
      if (!pending) {
        const reload = failed || !snap?.projects;
        failed = false;
        try {
          apply(reload ? await api("/api/state") : snap);
        } catch {}
      }
      if (error) {
        emit("error", error.message);
        throw error;
      }
      return snap;
    };
    const result = chain.then(run);
    chain = result.catch(() => {});
    return result;
  }
  /* Resolves once everything sent so far is saved and shown. */
  const idle = async () => {
    while (pending) await chain;
  };
  const quietly = (promise) => promise.catch(() => null); // the error was already shown

  /* Pick up what agents and other tabs changed. */
  async function refresh() {
    if (pending) return;
    const before = sent;
    const snap = await api("/api/state");
    if (pending || before !== sent) return; // a change went out meanwhile; its reply is newer
    const { title, port, api: version, projects, counts } = snap;
    if (signatureOf({ title, port, api: version, projects, counts }) !== signature) apply(snap);
  }

  const hit = (id) => index.get(id) || null;
  const project = (id) => data.projects?.find((p) => p.id === id || p.slug === id) || null;
  const { latest } = Plan;

  /* The pinned reference, else a suggestion: the newest earlier winner, then the
     original, then whatever the newest generation was built from. */
  function reference(group) {
    const pinned = group.referenceMockupId && hit(group.referenceMockupId);
    if (pinned) return { ...pinned, pinned: true, why: "pinned by you" };
    for (const gen of group.generations.slice(0, -1).reverse()) {
      const winner = gen.mockups.find((m) => m.winner);
      if (winner) return { ...hit(winner.id), pinned: false, why: "suggested: your last winner" };
    }
    if (group.baseline) return { ...hit(group.baseline.id), pinned: false, why: "suggested: the original" };
    const from = latest(group)?.baseMockupId;
    if (from && hit(from)) return { ...hit(from), pinned: false, why: "suggested: what these were built from" };
    return null;
  }
  const label = (h) => (h.m.baseline ? "Original" : `Gen ${h.gen.index} ${h.m.variant}`);
  const summary = (m) => (m.notes || m.title || "").replace(/\s+/g, " ").trim();

  /* -------------------------------------------------------------- actions */

  const mockupPath = (id, action) => `/api/mockups/${enc(id)}/${action}`;
  const groupPath = (g, action) => `/api/projects/${enc(g.projectId)}/groups/${enc(g.id)}/${action}`;
  const projectPath = (p, rest = "") => `/api/projects/${enc(p.id)}${rest}`;

  const act = {
    verdict(id, v) {
      const { m } = hit(id);
      if (m.baseline) return;
      m.verdict = m.verdict === v ? null : v;
      emit("mockup");
      quietly(send(mockupPath(id, "verdict"), { verdict: m.verdict }));
    },
    pick(id) {
      const { m, gen, group } = hit(id);
      if (m.baseline || gen !== latest(group)) return;
      const on = !m.winner;
      for (const x of gen.mockups) x.winner = on && x === m;
      emit("mockup");
      quietly(send(mockupPath(id, on ? "pick" : "unpick")));
    },
    comment(id, text, pin) {
      hit(id).m.messages.push({ text, pin: pin || undefined });
      emit("mockup");
      return send(mockupPath(id, "feedback"), { text, pin });
    },
    keep(id, label, pin) {
      hit(id).m.keeps.push({ id: `new-${Date.now()}`, label, pin: pin || undefined });
      emit("mockup");
      return send(mockupPath(id, "keep"), { label, pin });
    },
    unkeep(id, keepId) {
      const { m } = hit(id);
      m.keeps = m.keeps.filter((k) => k.id !== keepId);
      emit("mockup");
      quietly(send(mockupPath(id, `keep/${enc(keepId)}`), {}, "DELETE"));
    },
    reference(id) {
      const { group } = hit(id);
      group.referenceMockupId = id;
      emit("reference");
      quietly(send(groupPath(group, "reference"), { mockupId: id }));
    },
    fidelity(group, fidelity) {
      group.fidelity = fidelity;
      quietly(send(groupPath(group, "fidelity"), { fidelity }));
    },
    group: (group, action, body) => send(groupPath(group, action), body), // hibernate, restore, queue, unqueue
    addGroup: (p, name, sourceMockupIds = []) => send(projectPath(p, "/groups"), { name, sourceMockupIds }),
    addRule: (p, text, groupId) => send(projectPath(p, "/rules"), { text, groupId }),
    removeRule: (p, id) => send(projectPath(p, `/rules/${enc(id)}`), {}, "DELETE"),
    status: (p, status) => send(projectPath(p), { status }, "PATCH"),
    createProject: (body) => send("/api/projects", body),
    iterate: (p, body) => send(projectPath(p, "/iterations"), body),
    implement: (p) => send(projectPath(p, "/implementation")),
    scan: () => send("/api/scan"),
  };

  /* ---------------------------------------------- lazy live grid previews */

  let loading = 0;
  const waiting = [];
  const pump = () => {
    while (loading < 3 && waiting.length) {
      const f = waiting.shift();
      if (f._want && f.isConnected) f._mount();
    }
  };
  const seen = new IntersectionObserver(
    (entries) => {
      for (const e of entries) {
        const f = e.target;
        f._want = e.isIntersecting;
        if (!e.isIntersecting) f.querySelector("iframe")?.remove();
        else if (!f.querySelector("iframe") && !waiting.includes(f)) waiting.push(f);
      }
      pump();
    },
    { rootMargin: "350px 0px" }
  );
  const sized = new ResizeObserver((entries) => entries.forEach((e) => fitThumb(e.target)));
  function fitThumb(f) {
    const frame = f.querySelector("iframe");
    if (frame && f.clientWidth) frame.style.transform = `scale(${f.clientWidth / 1440})`;
  }
  function thumb(m) {
    const f = el(`<div class="live"><span class="live-wait">Loading ${esc(m.variant)}</span></div>`);
    f._mount = () => {
      if (nested) {
        f.firstChild.textContent = "Live preview";
        return;
      }
      loading++;
      const frame = document.createElement("iframe");
      frame.src = m.src;
      frame.tabIndex = -1;
      frame.title = m.title || m.variant;
      frame.setAttribute("aria-hidden", "true");
      let done = false;
      const end = () => {
        if (done) return;
        done = true;
        loading--;
        f.classList.add("ready");
        pump();
      };
      frame.addEventListener("load", end);
      setTimeout(end, 4000); // a slow mockup must not hold up the others
      f.appendChild(frame);
      fitThumb(f);
    };
    seen.observe(f);
    sized.observe(f);
    return f;
  }

  return {
    nested, esc, el, hit, project, latest, reference, label, summary, act, thumb, refresh, idle,
    get data() { return data; },
    get outdated() { return !(data.api >= NEEDS_API); },
    on: (f) => listeners.add(f),
  };
})();
