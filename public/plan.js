/* Suggests the next round from verdicts, comments and keeps.
   Plain rules over a group from /api/state. No model is called and nothing is saved here. */
(() => {
  const COUNTS = [1, 2, 3, 4, 5, 8, 10];

  const latest = (group) => group.generations[group.generations.length - 1] || null;
  const genOf = (group) => latest(group)?.index || 0;
  const sorted = (gen) => (gen?.mockups || []).slice().sort((a, b) => a.variant.localeCompare(b.variant, undefined, { numeric: true }));
  // The picked winner, or the only design of a one-design generation (same rule as the server).
  const baseOf = (group) => {
    const ms = latest(group)?.mockups || [];
    return ms.find((m) => m.winner) || (ms.length === 1 ? ms[0] : null);
  };
  const keepsOf = (group) =>
    [...(group.baseline ? [group.baseline] : []), ...group.generations.flatMap((g) => g.mockups)].flatMap((m) => m.keeps.map((k) => ({ ...k, m })));

  const names = (ms) => {
    const n = ms.map((m) => m.variant);
    return n.length < 2 ? n.join("") : `${n.slice(0, -1).join(", ")} and ${n[n.length - 1]}`;
  };
  const quote = (text) => `“${text.trim().replace(/[.!]+$/, "")}”`;
  const near = (n) => COUNTS.reduce((best, x) => (Math.abs(x - n) < Math.abs(best - n) ? x : best), 4);

  function sides(group) {
    const ms = sorted(latest(group));
    return {
      ms,
      base: baseOf(group),
      strong: ms.filter((m) => m.verdict === "strong" || m.winner),
      maybe: ms.filter((m) => m.verdict === "maybe" && !m.winner),
      reject: ms.filter((m) => m.verdict === "reject" && !m.winner),
      judged: ms.filter((m) => m.verdict || m.winner),
    };
  }

  /* What to start from: a plan mode, or null when nothing is judged yet. */
  function start(group) {
    const { ms, reject, judged } = sides(group);
    if (!judged.length) return null;
    if (ms.some((m) => m.winner)) return "evolve";
    if (reject.length === ms.length) return "fresh";
    return ms.length === 1 ? "evolve" : "ratings";
  }

  /* One short line for each thing the person said about the newest generation. */
  function points(group, from) {
    const { ms, base, strong, maybe, reject } = sides(group);
    const out = [];
    const add = (id, text) => out.push({ id, text });
    const said = (list) => list.forEach((m) => m.messages.forEach((x, i) => add(`${m.id}:${i}`, `On ${m.variant}: ${quote(x.text)}`)));
    const kept = () => ms.forEach((m) => m.keeps.forEach((k) => add(k.id, `Keep from ${m.variant}: ${quote(k.label)}`)));
    if (from === "evolve" && base) {
      const others = strong.filter((m) => m !== base);
      add("base", `Keep ${base.variant} as the base`);
      said([base]);
      if (others.length) add("strong", `Bring in what works in ${names(others)}`);
      said(others);
      kept();
      said(maybe.filter((m) => m !== base));
      if (reject.length) add("reject", `Avoid what ${names(reject)} ${reject.length > 1 ? "do" : "does"}`);
      said(reject);
    } else if (from === "ratings") {
      if (strong.length) add("strong", `${strong.length > 1 ? "Merge what works in" : "Build on"} ${names(strong)}`);
      said(strong);
      if (maybe.length) add("maybe", `Improve ${names(maybe)}`);
      said(maybe);
      kept();
      if (reject.length) add("reject", `Drop ${names(reject)}`);
      said(reject);
    } else if (from === "fresh") {
      said(strong);
      kept();
      if (reject.length) add("reject", `Go in a different direction from ${names(reject)}`);
      said(reject);
    } else if (from === "revise" && base) {
      said([base]);
    }
    return out;
  }
  const text = (list) => (list.length ? `${list.map((x) => x.text).join(". ")}.` : "");

  /* Up to three complete next rounds, best guess first. */
  function rounds(group) {
    const { ms, base, strong, maybe, reject, judged } = sides(group);
    if (!judged.length) return [];
    const n = near(ms.length);
    const out = [];
    const add = (id, title, line, from, count, note = text(points(group, from))) => out.push({ id, title, line, from, count, note: note.trim() });
    const ratings = (skip) => text(points(group, "ratings").filter((x) => !skip.includes(x.id)));
    const win = ms.find((m) => m.winner) || (ms.length === 1 && !reject.length ? base : null);
    const others = strong.filter((m) => m !== win);
    if (win) {
      add("refine", `Refine ${win.variant}`, "Same design, better details", "evolve", n);
      if (win.messages.length) add("fix", `Just fix ${win.variant}`, "Only what you commented on", "revise", 1);
      if (others.length) add("blend", `Blend ${names([win, ...others])}`, "One design with the best of each", "ratings", n);
    } else if (strong.length > 1) {
      add("merge", `Merge ${names(strong)}`, "The best of each in one design", "ratings", n);
      add("each", "Push each one further", `One new version of ${names(strong)}`, "ratings", near(strong.length), `Make one improved version of each: ${names(strong)}. Do not merge them. ${ratings(["strong", "maybe"])}`);
    } else if (strong.length) {
      add("merge", `Build on ${names(strong)}`, "New takes on your favorite", "ratings", n);
    }
    if (maybe.length && !win && out.length < 2) {
      add("maybes", `Rescue ${names(maybe)}`, `Fix what holds ${maybe.length > 1 ? "them" : "it"} back`, "ratings", n, `Fix what holds ${names(maybe)} back. ${ratings(["maybe"])}`);
    }
    if (out.length < 3) {
      add("new", "Try something new", reject.length ? `Different from ${names(reject)}` : "New ideas, no base", "fresh", n, `Explore new directions. ${text(points(group, "fresh"))}`);
    }
    return out;
  }

  /* One suggested idea per upcoming design. The last of four or more is a surprise. */
  function ideas(group, { from, round = null, count, hasReference = false }) {
    const { base, strong, maybe } = sides(group);
    const v = base?.variant;
    const applied = (m, otherwise) => m.variant + (m.messages.length ? " with your comments applied" : otherwise);
    if (round === "each" && strong.length) {
      return Array.from({ length: count }, (_, i) => {
        const m = strong[i % strong.length];
        return i >= strong.length ? `${m.variant}, a second take` : applied(m, ", improved");
      });
    }
    const list = [];
    if (round === "merge" && strong.length > 1) {
      list.push(`${names(strong)} merged`, ...strong.map((m) => `The merge, led by ${m.variant}`), "A simpler merge", "A bolder merge", "The merge in a different layout");
    } else if (round === "blend" && base) {
      const others = strong.filter((m) => m !== base);
      list.push(`${names([base, ...others])} blended`, ...others.map((m) => `${v}, with the best of ${m.variant}`), "A simpler blend", "A bolder blend", "The blend in a different layout");
    } else if (round === "maybes") {
      list.push(...maybe.map((m) => `${m.variant} with its problems fixed`), ...maybe.flatMap((m) => [`${m.variant}, simpler`, `${m.variant}, bolder`]));
    } else if (from === "evolve" && base) {
      list.push(applied(base, ", polished"));
      strong.filter((m) => m !== base).forEach((m) => list.push(`${v} with the best of ${m.variant}`));
      sorted(latest(group)).flatMap((m) => m.keeps).forEach((k) => list.push(`${v}, keeping ${quote(k.label)}`));
      list.push(`${v}, simpler`, `${v}, bolder`, `${v} with a different layout`, `${v}, calmer`, `${v}, denser`);
    } else if (from === "revise" && base) {
      list.push(text(points(group, "revise")).replace(/\.$/, "") || `${v} with only the fix`, "Another way to fix it", "The smallest possible fix");
    } else if (from === "ratings") {
      const s = strong.length ? strong : maybe;
      const all = names(s);
      if (s.length > 1) list.push(`${all} merged`);
      s.forEach((m) => list.push(applied(m, ", improved")));
      if (strong.length) maybe.forEach((m) => list.push(`${m.variant} with its problems fixed`));
      list.push(s.length > 1 ? "A simpler merge" : s.length ? `${all}, simpler` : "The simplest version");
      list.push(s.length ? `A bolder take on ${all}` : "The boldest version", s.length ? `${all} in a different layout` : "A different layout");
    } else if (from === "combine") {
      list.push("Every kept feature together", "Kept features, simpler", "Kept features, bolder", "Kept features in a new layout");
    } else {
      if (hasReference) list.push("Closest to the reference");
      list.push("The simplest version", "The boldest version", "A completely different layout", "The calmest version", "The most compact version", "The most playful version");
    }
    while (list.length < count) list.push("A different take");
    const out = list.slice(0, count).map((x) => x.slice(0, 300)); // the server's limit
    if (count > 3) out[count - 1] = "A surprise";
    return out;
  }

  globalThis.Plan = { COUNTS, latest, genOf, sorted, baseOf, keepsOf, near, start, points, text, rounds, ideas };
})();
