/* The "Plan the next round" sidebar: what the person chose for each group, and the
   request it becomes. Suggestions come from plan.js. Choices live here until sent. */
window.Planner = (S) => {
  const { esc, hit, label, latest } = Hub;
  const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
  const letter = (i) => String.fromCharCode(65 + i);

  const SCOPES = [["free", "Any amount of change"], ["1-element", "1 element per design"], ["1-2", "1 to 2 changes per design"], ["3-5", "3 to 5 changes per design"], ["restyle", "Restyle only, layout locked"]];
  const FIDELITIES = [["free", "Free"], ["keep-function", "Keep every function"], ["keep-layout", "Keep the layout"]];

  const EACH_KEY = "mockuphub:planEach";
  let planEach = false;
  try {
    planEach = localStorage.getItem(EACH_KEY) === "1";
  } catch {}
  let startOpen = false; // the full "start from" list
  let moreOpen = false;

  const actives = (project = S.project) => project.groups.filter((g) => !g.hibernated && !g.queuedForImplementation);

  /* ------------------------------------------------- the person's choices */

  const plans = new Map(); // group key -> choices; null means "use the suggestion"
  function plan(group = S.group) {
    const gen = Plan.genOf(group);
    let p = plans.get(group.key);
    if (p && p.gen === gen) return p;
    // A new generation starts a new plan. Words that were never sent stay.
    const unsent = p && !p.sent ? p.typed : null;
    p = {
      gen,
      on: null,
      round: null,
      from: null,
      count: null,
      typed: unsent,
      scope: p?.scope || "free",
      refs: p?.refs || new Set(),
      baseline: false,
      keepOff: new Set(),
      sources: gen ? [] : group.seedSourceIds.slice(),
      ideas: {},
      ideasSeen: false,
      sent: false,
    };
    plans.set(group.key, p);
    return p;
  }

  /* Ways to start: [mode, title, line, possible]. */
  function approaches(group) {
    const base = Plan.baseOf(group);
    const judged = Plan.sorted(latest(group)).some((m) => m.verdict || m.winner);
    const kept = Plan.keepsOf(group).length;
    const mixed = plan(group).sources.filter(hit).length;
    return [
      ["evolve", "Evolve the winner", base ? `${base.variant} stays the base` : "Pick a winner first", Boolean(base)],
      ["ratings", "Use my verdicts", judged ? "Build on strong, drop rejected" : "Judge at least one first", judged],
      ["revise", "Quick fix", base ? `One small change to ${base.variant}` : "Pick a winner first", Boolean(base)],
      ["combine", "Combine kept features", kept ? plural(kept, "kept feature") : "Keep a feature first", Boolean(kept)],
      ["sources", "Mix chosen designs", mixed ? `${plural(mixed, "design")} chosen` : "From any generation or group", true],
      ["fresh", "Start fresh", "New ideas, no base", true],
      ["project-fresh", "Restart the whole project", "New ideas for every group", true],
    ];
  }

  /* The plan as it stands: the person's choices, with suggestions filling the gaps. */
  function resolve(group = S.group) {
    const p = plan(group);
    const rounds = Plan.rounds(group);
    const round = p.round === "own" || !rounds.length ? null : rounds.find((r) => r.id === p.round) || rounds[0];
    const possible = (mode) => mode && approaches(group).some((x) => x[0] === mode && x[3]);
    const from =
      round?.from ||
      [p.from, p.sources.length && "sources", Plan.start(group), "evolve"].find(possible) ||
      "fresh";
    const count = p.count ?? round?.count ?? (from === "revise" ? 1 : Plan.near(latest(group)?.mockups.length || 4));
    const draft = round ? round.note : Plan.text(Plan.points(group, from));
    const note = (p.typed ?? draft).trim();
    return { p, rounds, round, from, count, draft, note, canPlanEach: from !== "project-fresh" && count > 1 };
  }

  const included = (group) => plan(group).on ?? (group === S.group || Boolean(plan(group).typed?.trim()));
  const inPrompt = () => actives().filter(included);

  const ideasKey = (r) => `${r.round?.id || "own"}/${r.from}`;
  const ownIdeas = (r) => r.p.ideas[ideasKey(r)] || {};
  const ideasFor = (group, r) =>
    Plan.ideas(group, { from: r.from, round: r.round?.id, count: r.count, hasReference: Boolean(Hub.reference(group)) }).map((idea, i) => ownIdeas(r)[i] ?? idea);

  /* --------------------------------------------------------------- pieces */

  const select = (key, value, options) =>
    `<select data-plan="${key}">${options.map(([id, text]) => `<option value="${id}" ${id === value ? "selected" : ""}>${text}</option>`).join("")}</select>`;

  function roundsSection(group, r) {
    const row = (id, title, line, count, on) =>
      `<button type="button" data-round="${id}" aria-pressed="${on}" class="${on ? "on" : ""}"><b>${esc(title)}</b><i>${count ? plural(count, "design") : ""}</i>${line ? `<small>${esc(line)}</small>` : ""}</button>`;
    const list = r.rounds.length
      ? `<div class="rounds">${r.rounds.map((x) => row(x.id, x.title, x.line, x === r.round ? r.count : x.count, x === r.round)).join("")}${row("own", "Set it up myself", "", 0, !r.round)}</div>`
      : `<p class="sm muted">${latest(group) ? "Judge a design to get suggested next rounds. Or set it up yourself:" : "Choose how the first designs start:"}</p>`;
    return `<section><h3>What next?</h3>${list}${r.round ? "" : `<div class="own">${startFrom(group, r)}</div>`}</section>`;
  }

  function startFrom(group, r) {
    const list = approaches(group);
    const [, title, line] = list.find((x) => x[0] === r.from);
    const chooser = startOpen
      ? `<div class="from">${list
          .map(
            ([id, t, l, ok]) =>
              `<label class="${id === r.from ? "on" : ""} ${ok ? "" : "off"}"><input type="radio" name="from" value="${id}" ${id === r.from ? "checked" : ""} ${ok ? "" : "disabled"}><span><b>${t}</b><small>${esc(l)}</small></span></label>`
          )
          .join("")}</div>`
      : `<button type="button" class="start" data-start aria-expanded="false"><span class="grow"><b>${title}</b><small>${esc(line)}</small></span><i>Change</i></button>`;
    return chooser + pickers(group, r);
  }

  function pickers(group, { p, from }) {
    if (from === "sources") {
      const chosen = p.sources.map(hit).filter(Boolean);
      return `<div class="sect"><h4>Designs to mix</h4>${chosen.map((h) => `<div class="sm">${esc(h.group.name)} · ${esc(label(h))}</div>`).join("") || `<div class="sm muted">None chosen yet</div>`}<button type="button" class="btn after" data-do="sources">Choose designs</button></div>`;
    }
    if (from === "combine") {
      return `<div class="sect checks"><h4>Features to combine</h4>${Plan.keepsOf(group)
        .map((k) => `<label><input type="checkbox" data-keepon="${esc(k.id)}" ${p.keepOff.has(k.id) ? "" : "checked"}><span>${esc(k.label)} <span class="muted">(${esc(label(hit(k.m.id)))})</span></span></label>`)
        .join("")}</div>`;
    }
    return "";
  }

  const PLACEHOLDER = { revise: "What exactly should the quick fix change?", combine: "How should the kept features fit together?", "project-fresh": "New direction for the whole project" };
  const REDRAFT = `<button class="link sm" type="button" data-redraft>Use the draft from my verdicts</button>`;
  function noteSection({ p, from, draft }) {
    const hint = p.typed !== null ? (draft ? REDRAFT : "") : draft ? "Drafted from your verdicts. Edit it if you like." : "";
    return `<section><h3>What should change?</h3><textarea data-plan="note" ${draft ? "data-drafted" : ""} aria-label="What should change?" placeholder="${PLACEHOLDER[from] || "What should change? One sentence is enough"}">${esc(p.typed ?? draft)}</textarea><div class="hint" id="notehint">${hint}</div></section>`;
  }

  const countSection = ({ count }) =>
    `<section><h3>How many designs</h3><div class="nums" role="group" aria-label="How many designs">${Plan.COUNTS.map((n) => `<button type="button" data-count="${n}" aria-pressed="${n === count}" class="${n === count ? "on" : ""}">${n}</button>`).join("")}</div></section>`;

  /* Ideas are optional. Off: none are sent, and the agent is free to choose. */
  function eachSection(group, r) {
    if (!r.canPlanEach) return "";
    if (planEach) r.p.ideasSeen = true;
    const rows = () =>
      ideasFor(group, r)
        .map((idea, i) => `<label><b>${letter(i)}</b><input data-idea="${i}" value="${esc(idea)}" maxlength="300" placeholder="Up to your agent" aria-label="Idea for design ${letter(i)}" autocomplete="off"></label>`)
        .join("");
    return `<section><button type="button" class="each" role="switch" aria-checked="${planEach}" data-each><span class="grow"><b>What you'll see next</b><small>${planEach ? "Leave one blank to let your agent choose" : "Off: your agent decides how they differ"}</small></span><span class="switch"></span></button>${
      planEach ? `<div class="ideas">${rows()}<button type="button" class="link sm" data-resetideas ${Object.keys(ownIdeas(r)).length ? "" : "hidden"}>Bring back the suggested ideas</button></div>` : ""
    }</section>`;
  }

  function groupsSection({ from }) {
    const list = actives();
    if (list.length < 2 || from === "project-fresh") return "";
    const line = (g) => {
      if (!included(g)) return "left out";
      const r = resolve(g);
      const title = r.round?.title || (r.from === "evolve" ? `Evolve ${Plan.baseOf(g).variant}` : approaches(g).find((x) => x[0] === r.from)[1]);
      return `${esc(title)}, ${r.count}`;
    };
    return `<section class="checks"><h3>Groups in this prompt</h3>${list.map((g) => `<label><input type="checkbox" data-include="${esc(g.id)}" ${included(g) ? "checked" : ""}><span>${esc(g.name)} <span class="muted">${line(g)}</span></span></label>`).join("")}</section>`;
  }

  function limits(group, p) {
    const rules = S.project.rules.length;
    return [p.scope !== "free" && "change scope", group.fidelity !== "free" && "fidelity", rules && plural(rules, "rule"), p.refs.size && "other groups", p.baseline && "original first"].filter(Boolean);
  }

  function moreSection(group, { p }) {
    const { rules, groups, app } = S.project;
    const set = limits(group, p);
    const others = groups.filter((g) => g !== group && (g.implementationMockupId || Plan.baseOf(g)));
    const nameOf = (id) => groups.find((g) => g.id === id)?.name || id;
    return `<details class="more" data-more ${moreOpen ? "open" : ""}><summary>More limits<span>${set.length ? `Set: ${esc(set.join(", "))}` : "Change scope, fidelity, rules, other groups"}</span></summary>
      <label>Change scope${select("scope", p.scope, SCOPES)}</label>
      <label>Fidelity to the original${select("fidelity", group.fidelity, FIDELITIES)}</label>
      <div class="sect"><h4>Rules sent with every prompt</h4>
        ${rules.map((r) => `<div class="ruleline"><span class="grow">${esc(r.text)} <span class="muted">${r.groupId ? esc(nameOf(r.groupId)) : "all groups"}</span></span><button type="button" class="link" data-unrule="${esc(r.id)}">Remove</button></div>`).join("")}
        <form class="ruleform" data-form="rule"><input name="text" data-keep placeholder="No gradients" aria-label="New rule" autocomplete="off"><button class="btn">Add rule</button><select name="scope" data-keep aria-label="Rule applies to"><option value="">All groups</option>${groups.map((g) => `<option value="${esc(g.id)}">Only ${esc(g.name)}</option>`).join("")}</select></form></div>
      ${others.length ? `<div class="sect checks"><h4>Stay consistent with</h4>${others.map((g) => `<label><input type="checkbox" data-refgroup="${esc(g.id)}" ${p.refs.has(g.id) ? "checked" : ""}><span>${esc(g.name)}</span></label>`).join("")}</div>` : ""}
      ${app?.path ? `<div class="sect checks"><label><input type="checkbox" data-baseline ${p.baseline ? "checked" : ""}><span>${group.baseline ? "Refresh" : "Capture"} the original app first</span></label></div>` : ""}
    </details>`;
  }

  /* One sentence that says what the button will ask for. */
  function sentence(group, r) {
    const { from, count, p } = r;
    const designs = plural(count, "design");
    const base = Plan.baseOf(group)?.variant;
    const mixed = p.sources.filter(hit).length;
    const what = {
      evolve: `${designs} evolving ${base}`,
      revise: count === 1 ? `one quick fix to ${base}` : `${count} takes on a quick fix to ${base}`,
      ratings: `${designs} from your verdicts`,
      combine: `${designs} combining what you kept`,
      sources: `${designs} mixing ${mixed ? plural(mixed, "chosen design") : "designs you choose"}`,
      fresh: plural(count, "fresh design"),
      "project-fresh": `${plural(count, "fresh design")} for every group`,
    }[from];
    const whole = from === "project-fresh";
    const self = whole || included(group);
    const others = whole ? 0 : inPrompt().filter((g) => g !== group).length;
    const parts = [self && `<b>${esc(what)}</b>`, others && `<b>${plural(others, self ? "other group" : "group")}</b>`].filter(Boolean);
    return `<div class="next">${parts.length ? `Makes ${parts.join(" and ")}${limits(group, p).length ? ", within the limits you set" : ""}.` : "No group is included yet."}</div>`;
  }

  /* ------------------------------------------------------------- sidebar */

  function sidebar(pills) {
    const group = S.group;
    const last = S.project.prompt ? `<button class="link sm" data-do="showprompt">Last prompt</button>` : "";
    if (!actives().includes(group)) return `<div class="sidein"><div class="sidebody"><h2>Plan the next round</h2><p class="muted">${group.queuedForImplementation ? "Reopen" : "Restore"} this group to plan another round.</p>${last}</div></div>`;
    const r = resolve(group);
    const gen = latest(group);
    return `<div class="sidein"><div class="sidebody" data-inner><h2>Plan the next round</h2>
      ${gen ? `<div class="vline"><h3>Verdicts</h3><span class="pills">${pills(gen)}</span></div>` : ""}
      ${roundsSection(group, r)}${noteSection(r)}${countSection(r)}${eachSection(group, r)}${groupsSection(r)}${moreSection(group, r)}
    </div><div class="sidefoot">${S.error ? `<div class="err" role="alert">${esc(S.error)}</div>` : ""}${sentence(group, r)}
      <button class="btn primary big" data-do="create">Create and copy prompt</button>
      <div class="foot2">${gen ? `<button class="btn quiet" data-do="finish">Send to implementation</button>` : ""}${last}</div></div></div>`;
  }

  /* -------------------------------------------------------------- request */

  function problem() {
    const current = resolve();
    if (current.from === "project-fresh") return current.note ? "" : "Say what the new direction is first.";
    const groups = inPrompt();
    if (!groups.length) return "Choose at least one group.";
    for (const g of groups) {
      const { p, from, note } = resolve(g);
      const name = groups.length > 1 ? `${g.name}: ` : "";
      if (from === "revise" && !note) return `${name}say what the quick fix should change.`;
      if (from === "sources" && !p.sources.some(hit)) return `${name}choose the designs to mix.`;
      if (from === "combine" && !Plan.keepsOf(g).some((k) => !p.keepOff.has(k.id))) return `${name}choose a kept feature.`;
      if (from === "project-fresh") return `${name}restarts the whole project. Open that group to do it, or leave it out.`;
    }
    return "";
  }

  /* The body for POST /iterations. */
  function request() {
    const current = resolve();
    const extras = (p) => ({ referenceGroupIds: [...p.refs], requestBaseline: p.baseline });
    if (current.from === "project-fresh") {
      return {
        kind: "project-fresh",
        projectNote: current.note,
        variantCount: current.count,
        changeBudget: current.p.scope,
        groups: actives().map((g) => ({ id: g.id, mode: "fresh", ...extras(plan(g)) })),
      };
    }
    return {
      kind: "iterate",
      groups: inPrompt().map((g) => {
        const r = resolve(g);
        const { p, from } = r;
        return {
          id: g.id,
          mode: from,
          note: r.note,
          variantCount: r.count,
          changeBudget: p.scope,
          ...extras(p),
          keepIds: from === "combine" ? Plan.keepsOf(g).filter((k) => !p.keepOff.has(k.id)).map((k) => k.id) : undefined,
          sourceIds: from === "sources" ? p.sources.filter(hit) : undefined,
          // Only ideas the person has had on screen are sent.
          ideas: planEach && p.ideasSeen && r.canPlanEach ? ideasFor(g, r) : undefined,
        };
      }),
    };
  }
  const markSent = (body) => body.groups.forEach(({ id }) => (plan(S.project.groups.find((g) => g.id === id)).sent = true));

  /* --------------------------------------------------------------- events */

  /* Each returns true when the sidebar has to be redrawn. */
  function click(t, d, byMouse) {
    if (d.round) {
      const { from } = resolve();
      const p = plan();
      p.round = d.round;
      p.count = null;
      if (d.round === "own") {
        p.from = from;
        startOpen = true;
      } else {
        p.typed = null;
        startOpen = false;
      }
    } else if (d.count) plan().count = Number(d.count);
    else if ("start" in d) startOpen = true;
    else if ("redraft" in d) plan().typed = null;
    else if ("each" in d) {
      planEach = !planEach;
      try {
        localStorage.setItem(EACH_KEY, planEach ? "1" : "0");
      } catch {}
    } else if ("resetideas" in d) delete plan().ideas[ideasKey(resolve())];
    else return false;
    S.error = "";
    return true;
  }

  /* Typing never redraws, so the caret stays where it is. */
  function input(t, d) {
    if (d.plan === "note") {
      const p = plan();
      p.typed = t.value;
      p.sent = false;
      const hint = document.getElementById("notehint");
      if ("drafted" in d && !hint.querySelector("button")) hint.innerHTML = REDRAFT;
      if (S.error) {
        S.error = "";
        document.querySelector(".err")?.remove();
      }
    } else if (d.idea) {
      const r = resolve();
      (r.p.ideas[ideasKey(r)] ||= {})[d.idea] = t.value;
      document.querySelector("[data-resetideas]").hidden = false;
    } else return false;
    return true;
  }

  function change(t, d) {
    const flip = (set, id, on) => (on ? set.add(id) : set.delete(id));
    if (t.name === "from") {
      plan().from = t.value;
      S.error = "";
    } else if (d.plan === "scope") plan().scope = t.value;
    else if (d.plan === "fidelity") Hub.act.fidelity(S.group, t.value);
    else if (d.include) plan(S.project.groups.find((g) => g.id === d.include)).on = t.checked;
    else if (d.refgroup) flip(plan().refs, d.refgroup, t.checked);
    else if ("baseline" in d) plan().baseline = t.checked;
    else if (d.keepon) flip(plan().keepOff, d.keepon, !t.checked);
    else return false;
    return true;
  }

  return {
    actives, plan, resolve, included, sidebar, problem, request, markSent, click, input, change,
    closeStart: () => (startOpen = false),
    setMore: (open) => (moreOpen = open),
  };
};
