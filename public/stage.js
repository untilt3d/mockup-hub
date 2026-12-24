/* The compare stage: live mockups beside the reference, scrolled and zoomed together.
   Frames are never moved in the DOM, because that would reload them. Only their boxes change. */
Hub.Stage = (() => {
  const { el, esc, hit, label, nested } = Hub;
  const WIDTH = { desktop: 1440, mobile: 390 };
  const GAP = 12;

  /* A short CSS selector, so the agent can find what a pin points at. */
  function cssPath(node) {
    const parts = [];
    while (node && node.nodeType === 1 && parts.length < 4) {
      if (node.id) {
        parts.unshift(`#${CSS.escape(node.id)}`);
        break;
      }
      let part = node.tagName.toLowerCase();
      if (part === "html" || part === "body") {
        parts.unshift(part);
        break;
      }
      const parent = node.parentElement;
      if (parent) {
        const same = [...parent.children].filter((c) => c.tagName === node.tagName);
        if (same.length > 1) part += `:nth-of-type(${same.indexOf(node) + 1})`;
      }
      parts.unshift(part);
      node = parent;
    }
    return parts.join(" > ");
  }

  return class Stage {
    /* opts: head(cell, stage) -> html, onKey(event, down), onChange(what) */
    constructor(root, opts) {
      this.root = root;
      this.opts = opts;
      this.cells = new Map(); // "ref", "ref2" (laid over the focused design) and "d:<id>"
      this.mode = "beside"; // beside | all | full
      this.device = "desktop";
      this.zoom = 1;
      this.scale = 1;
      this.blend = 0;
      this.designs = [];
      this.ref = null;
      this.focusId = null;
      this.flipped = false;
      this.x = 0;
      this.y = 0;
      this.pin = null;
      this.pinning = false;
      new ResizeObserver(() => this.layout()).observe(root);
      root.addEventListener("scroll", () => {
        const c = this.refStays && this.cells.get("ref");
        if (c) c.box.style.top = `${root.scrollTop}px`;
      });
    }

    open({ designs, ref, focus, mode }) {
      this.close();
      Object.assign(this, { designs, ref, focusId: focus || designs[0], x: 0, y: 0, blend: 0, pin: null });
      if (mode) this.mode = mode;
      // The pair being looked at loads first.
      if (ref) this.make("ref", ref);
      this.make(`d:${this.focusId}`, this.focusId);
      if (ref) this.make("ref2", ref);
      for (const id of designs) if (id !== this.focusId) this.make(`d:${id}`, id);
      this.layout();
    }

    close() {
      this.root.textContent = "";
      this.cells.clear();
      this.flipped = false;
      this.setPinning(false);
    }

    make(key, id) {
      const box = el(
        `<section class="cell"><header></header><div class="view"><iframe title="${esc(label(hit(id)))}"></iframe><div class="pins"></div></div></section>`
      );
      const c = { key, id, box, head: box.children[0], view: box.children[1], frame: box.querySelector("iframe"), pins: box.querySelector(".pins"), scale: 1, set: null };
      c.frame.addEventListener("load", () => this.wire(c));
      this.show(c, id);
      c.view.addEventListener("scroll", () => {
        if (Math.abs(c.view.scrollLeft - this.x) > 1 && this.visible(c)) {
          this.x = c.view.scrollLeft;
          for (const o of this.cells.values()) o.view.scrollLeft = this.x;
        }
        this.drawPins(c);
      });
      box.addEventListener("pointerdown", () => key.startsWith("d:") && this.focus(id), true);
      this.cells.set(key, c);
      this.root.appendChild(box);
    }

    show(c, id) {
      const { src } = hit(id).m;
      c.id = id;
      if (c.src === src) return;
      c.src = src;
      c.ready = false;
      if (!nested) c.frame.src = src;
    }

    setRef(id) {
      this.ref = id;
      if (!id) this.flipped = false;
      for (const key of ["ref", "ref2"]) {
        const c = this.cells.get(key);
        if (!id) {
          c?.box.remove();
          this.cells.delete(key);
        } else if (c) this.show(c, id);
        else this.make(key, id);
      }
      this.layout();
    }

    setDesigns(ids, focus) {
      for (const [key, c] of [...this.cells]) {
        if (!key.startsWith("d:")) continue;
        if (ids.includes(c.id)) this.show(c, c.id); // reloads when the file was registered again
        else {
          c.box.remove();
          this.cells.delete(key);
        }
      }
      this.designs = ids;
      if (!ids.includes(this.focusId)) {
        this.focusId = ids.includes(focus) ? focus : ids[0];
        this.flipped = false;
        this.pin = null;
      }
      for (const id of ids) if (!this.cells.has(`d:${id}`)) this.make(`d:${id}`, id);
      this.layout();
    }

    /* ------------------------------------------------------- scrolling */

    /* Long pages use the whole pane. Apps that fill the window keep a normal
       900px-high screen, or they would stretch into empty space. */
    frameHeight(c, h) {
      if (this.device === "mobile" || h <= 900 || !c.ready) return h;
      if (c.fillsWindow === undefined) {
        c.frame.style.height = `${h}px`;
        const page = c.frame.contentDocument?.scrollingElement;
        c.fillsWindow = Boolean(page) && page.scrollHeight <= page.clientHeight + 4;
      }
      return c.fillsWindow ? 900 : h;
    }

    /* The element that really scrolls: the page, or an app's largest inner scroller. */
    scroller(c) {
      const doc = c.frame.contentDocument;
      const page = doc?.scrollingElement;
      if (!page) return null;
      const scrolls = (e) => e.scrollHeight > e.clientHeight + 4;
      if (scrolls(page) && getComputedStyle(doc.body).overflowY !== "hidden") return page;
      if (c.inner?.isConnected && scrolls(c.inner)) return c.inner;
      let best = null;
      let most = 0;
      for (const e of doc.body?.querySelectorAll("*") || []) {
        if (!scrolls(e) || e.clientHeight < 200 || !/auto|scroll/.test(getComputedStyle(e).overflowY)) continue;
        const area = e.clientWidth * e.clientHeight;
        if (area > most) {
          most = area;
          best = e;
        }
      }
      c.inner = best;
      return best || page;
    }

    wire(c) {
      const win = c.frame.contentWindow;
      let doc;
      try {
        doc = win.document;
      } catch {
        return;
      }
      if (!doc || win.location.href === "about:blank") return;
      c.ready = true;
      c.inner = null;
      c.fillsWindow = undefined;
      c.box.classList.add("ready");
      doc.addEventListener("scroll", () => this.scrolled(c), { capture: true, passive: true });
      win.addEventListener("keydown", (e) => this.opts.onKey(e, true), true);
      win.addEventListener("keyup", (e) => this.opts.onKey(e, false), true);
      doc.addEventListener("pointerdown", () => c.key.startsWith("d:") && this.focus(c.id), true);
      this.layout();
      this.place(c);
      setTimeout(() => {
        // Late layout can move the page. Never undo a scroll the person already made.
        const s = c.ready && this.scroller(c);
        if (s && Math.abs(s.scrollTop - (c.set || 0)) < 2) this.place(c);
      }, 400);
    }

    visible(c) {
      return c.box.classList.contains("show");
    }

    scrolled(c) {
      this.drawPins(c);
      if (!this.visible(c)) return;
      const s = this.scroller(c);
      if (!s || (c.set !== null && Math.abs(s.scrollTop - c.set) < 2)) return; // our own move
      this.y = c.set = s.scrollTop;
      for (const o of this.cells.values()) if (o !== c && this.visible(o)) this.place(o);
    }

    place(c) {
      const s = c.ready && this.scroller(c);
      if (!s) return;
      c.set = Math.min(this.y, Math.max(0, s.scrollHeight - s.clientHeight));
      s.scrollTo({ top: c.set, behavior: "instant" });
      c.set = s.scrollTop;
      this.drawPins(c);
    }

    /* -------------------------------------------------------- controls */

    focus(id) {
      if (id === this.focusId || !this.designs.includes(id)) return;
      this.focusId = id;
      this.flipped = false; // moving on shows the next design, not the reference again
      this.pin = null;
      this.setPinning(false);
      this.layout();
      this.opts.onChange("focus");
    }
    step(n) {
      const id = this.designs[this.designs.indexOf(this.focusId) + n];
      if (id) this.focus(id);
    }
    setMode(mode) {
      this.mode = mode;
      this.layout();
      this.opts.onChange("mode");
    }
    setDevice(device) {
      Object.assign(this, { device, zoom: 1, x: 0, pin: null });
      this.layout();
      this.opts.onChange("device");
    }
    setZoom(zoom) {
      this.zoom = Math.max(1, Math.min(4, zoom));
      if (this.zoom === 1) this.x = 0;
      this.layout();
      this.opts.onChange("zoom");
    }
    setBlend(blend) {
      this.blend = blend;
      this.holdHeads = true; // keep the slider that is being dragged
      this.layout();
      this.holdHeads = false;
    }
    /* Show the reference exactly where the focused design is, until it is turned off.
       Both frames stay loaded, so whatever was clicked open in either is still there. */
    flip(on) {
      if (!this.ref || on === this.flipped) return;
      this.flipped = on;
      if (on) this.setPinning(false); // pins go on the design, which is now hidden
      this.layout();
      this.opts.onChange("flip");
    }

    /* ---------------------------------------------------------- layout */

    /* Where each box goes. refStays: the reference stays put while the designs scroll. */
    boxes(W, H, headHeight) {
      const mobile = this.device === "mobile";
      const rect = new Map();
      let refStays = false;
      if (this.mode === "all") {
        const keys = [...(this.ref ? ["ref"] : []), ...this.designs.map((d) => `d:${d}`)];
        const n = keys.length;
        const vh = mobile ? 844 : 900;
        let best = null;
        for (let cols = 1; cols <= n; cols++) {
          const rows = Math.ceil(n / cols);
          const w = (W - GAP * (cols - 1)) / cols;
          const h = (H - GAP * (rows - 1)) / rows;
          const s = Math.min(w / WIDTH[this.device], (h - headHeight) / vh);
          if (!best || s > best.s) best = { s, cols, w, h };
        }
        const minW = mobile ? 200 : Math.min(330, W);
        if (best.w < minW) {
          best.cols = Math.max(1, Math.floor((W + GAP) / (minW + GAP)));
          best.w = (W - GAP * (best.cols - 1)) / best.cols;
          best.h = best.w * (mobile ? 1.7 : 0.66) + headHeight;
          refStays = best.cols > 1 && Boolean(this.ref);
        }
        const { cols, w, h } = best;
        const at = (i, columns, first) => ({ x: (first + (i % columns)) * (w + GAP), y: Math.floor(i / columns) * (h + GAP), w, h });
        if (refStays) {
          rect.set("ref", { x: 0, y: this.root.scrollTop, w, h: H });
          keys.slice(1).forEach((k, i) => rect.set(k, at(i, cols - 1, 1)));
        } else keys.forEach((k, i) => rect.set(k, at(i, cols, 0)));
      } else {
        const two = this.mode === "beside" && this.ref;
        const w = two ? (W - GAP) / 2 : W;
        if (two) rect.set("ref", { x: 0, y: 0, w, h: H });
        for (const d of this.designs) rect.set(`d:${d}`, { x: two ? w + GAP : 0, y: 0, w, h: H });
      }
      if (this.ref) rect.set("ref2", rect.get(`d:${this.focusId}`));
      return { rect, refStays };
    }

    layout() {
      const W = this.root.clientWidth;
      const H = this.root.clientHeight;
      if (!W || !this.cells.size) return;
      const vw = WIDTH[this.device];
      const vh = this.device === "mobile" ? 844 : 900;
      const all = this.mode === "all";
      const headHeight = all ? 42 : 52;
      this.root.classList.toggle("all", all);
      const { rect, refStays } = this.boxes(W, H, headHeight);
      const blending = this.mode === "full" && this.blend > 0;

      for (const c of this.cells.values()) {
        const r = rect.get(c.key);
        const isDesign = c.key.startsWith("d:");
        const focused = c.key === `d:${this.focusId}`;
        let show = Boolean(r) && (!isDesign || all || focused);
        if (c.key === "ref2") show = Boolean(r) && (this.flipped || blending);
        if (focused && this.flipped) show = false;
        const was = this.visible(c);
        c.box.classList.toggle("show", show);
        c.box.classList.toggle("focus", focused);
        c.box.classList.toggle("isref", !isDesign);
        c.box.classList.toggle("see", focused && blending);
        c.width = r?.w;
        if (!r) continue;

        Object.assign(c.box.style, { left: `${r.x}px`, top: `${r.y}px`, width: `${r.w}px`, height: `${r.h}px`, zIndex: focused && blending ? 3 : c.key === "ref2" ? 2 : 1 });
        c.head.style.height = `${headHeight}px`;
        const w = r.w - 4;
        const h = r.h - headHeight - 4;
        const scale = (this.device === "mobile" ? Math.min(1, w / vw, h / vh) : w / vw) * this.zoom;
        const rescaled = c.scale !== scale;
        c.scale = scale;
        c.left = Math.max(0, (w - vw * scale) / 2);
        Object.assign(c.frame.style, {
          width: `${vw}px`,
          height: `${this.frameHeight(c, Math.round(h / scale))}px`,
          transform: `scale(${scale})`,
          marginLeft: `${c.left}px`,
          opacity: focused && blending ? 1 - this.blend : 1,
        });
        if (show) {
          if (!this.holdHeads || !was) this.drawHead(c);
          if (!was || rescaled) this.place(c);
          c.view.scrollLeft = this.x;
        }
        this.drawPins(c);
      }

      const f = all && rect.get(`d:${this.focusId}`);
      const top = this.root.scrollTop;
      if (!all) this.root.scrollTop = 0;
      else if (f && (f.y < top || f.y + f.h > top + H)) this.root.scrollTop = f.y;
      this.refStays = refStays;
      this.scale = this.cells.get(`d:${this.focusId}`)?.scale || 1;
      if (this.pinning) this.setPinning(true);
    }

    drawHead(c) {
      const html = this.opts.head(c, this);
      if (c.html !== html) c.head.innerHTML = c.html = html;
    }
    heads() {
      for (const c of this.cells.values()) {
        if (this.visible(c)) this.drawHead(c);
        this.drawPins(c);
      }
    }

    /* ------------------------------------------------------------ pins */

    drawPins(c) {
      const m = hit(c.id)?.m;
      if (!m) return;
      const top = c.ready ? this.scroller(c)?.scrollTop || 0 : 0;
      const list = [
        ...m.messages.map((x, i) => ({ pin: x.pin, mark: i + 1, text: x.text, cls: "" })),
        ...m.keeps.map((k) => ({ pin: k.pin, mark: "K", text: `Keep: ${k.label}`, cls: "keep" })),
      ];
      if (c.key === `d:${this.focusId}`) list.push({ pin: this.pin, mark: "+", text: "Goes with your next comment", cls: "new" });
      const html = list
        .filter(({ pin }) => pin && (pin.viewport || "desktop") === this.device)
        .map(({ pin, mark, text, cls }) => {
          const at = `left:${pin.x * c.scale + (c.left || 0)}px;top:${(pin.y - top) * c.scale}px`;
          const region = pin.w ? `<i class="region ${cls}" style="${at};width:${pin.w * c.scale}px;height:${pin.h * c.scale}px"></i>` : "";
          return `${region}<b class="pin ${cls}" title="${esc(text)}" style="${at}">${mark}</b>`;
        })
        .join("");
      if (c.pinHtml !== html) c.pins.innerHTML = c.pinHtml = html;
    }

    /* Catch one click or drag over the focused design. */
    setPinning(on) {
      this.root.querySelectorAll(".catch").forEach((x) => x.remove());
      this.pinning = on;
      if (on && this.flipped) return this.flip(false); // its layout calls back here
      const c = on && this.cells.get(`d:${this.focusId}`);
      if (!c) return;
      const layer = el(`<div class="catch" title="Click a spot, or drag over an area"><i class="region new" hidden></i></div>`);
      const region = layer.firstChild;
      let from = null;
      const point = (e) => {
        const r = layer.getBoundingClientRect();
        return [e.clientX - r.left, e.clientY - r.top];
      };
      const area = (a, b) => ({ x: Math.min(a[0], b[0]), y: Math.min(a[1], b[1]), w: Math.abs(a[0] - b[0]), h: Math.abs(a[1] - b[1]) });
      layer.onpointerdown = (e) => {
        e.preventDefault();
        from = point(e);
        layer.setPointerCapture(e.pointerId);
      };
      layer.onpointermove = (e) => {
        if (!from) return;
        const r = area(from, point(e));
        region.hidden = false;
        Object.assign(region.style, { left: `${r.x}px`, top: `${r.y}px`, width: `${r.w}px`, height: `${r.h}px` });
      };
      layer.onpointerup = (e) => {
        if (!from) return;
        const r = area(from, point(e));
        this.dropPin(c, { x: (r.x - (c.left || 0)) / c.scale, y: r.y / c.scale, w: r.w / c.scale, h: r.h / c.scale });
      };
      layer.style.width = `${c.view.scrollWidth}px`;
      c.view.appendChild(layer);
    }

    /* r is in the mockup's own pixels, measured from the top of what is visible. */
    dropPin(c, r) {
      const region = r.w > 8 && r.h > 8;
      const pin = { x: Math.round(r.x), y: Math.round(r.y + (this.scroller(c)?.scrollTop || 0)), viewport: this.device };
      if (region) Object.assign(pin, { w: Math.round(r.w), h: Math.round(r.h) });
      const node = c.frame.contentDocument?.elementFromPoint(region ? r.x + r.w / 2 : r.x, region ? r.y + r.h / 2 : r.y);
      if (node) {
        pin.selector = cssPath(node);
        pin.snippet = String(node.innerText || node.textContent || "").replace(/\s+/g, " ").trim().slice(0, 80);
      }
      this.pin = pin;
      this.setPinning(false);
      this.drawPins(c);
      this.opts.onChange("pin");
    }
  };
})();
