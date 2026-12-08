(function () {
  const THEMES = [
    { id: "neon", name: "Neon", swatch: "#00FFE0", mode: "dark", group: "dark" },
    { id: "nord", name: "Nord", swatch: "#5BC8E8", mode: "dark", group: "dark" },
    { id: "solarized", name: "Solarized", swatch: "#268BD2", mode: "dark", group: "dark" },
    { id: "obsidian", name: "Obsidian", swatch: "#A78BFA", mode: "dark", group: "dark" },
    { id: "dracula", name: "Dracula", swatch: "#BD93F9", mode: "dark", group: "dark" },
    { id: "gruvbox", name: "Gruvbox", swatch: "#FE8019", mode: "dark", group: "dark" },
    { id: "custom", name: "Custom", swatch: null, mode: "dark", group: "dark" },
    { id: "notion", name: "Notion", swatch: "#0B6BD4", mode: "light", group: "light" },
    { id: "catppuccin-latte", name: "Catppuccin Latte", swatch: "#1E66F5", mode: "light", group: "light" },
    { id: "solarized-light", name: "Solarized Light", swatch: "#0E6A9E", mode: "light", group: "light" },
  ];

  const STORAGE_KEYS = {
    theme: "mockuphub:theme",
    custom: "mockuphub:custom-theme",
    tokens: "mockuphub:custom-tokens",
  };

  const DEFAULT_CUSTOM_SETTINGS = Object.freeze({
    accent: "#5BC8E8",
    mode: "dark",
    hueShift: 0,
    saturation: 1,
    brightness: 1,
  });

  function clamp(value, lo, hi) {
    return Math.min(hi, Math.max(lo, value));
  }

  function hexToHsl(hex) {
    let m = hex.replace("#", "");
    if (m.length === 3) m = m[0] + m[0] + m[1] + m[1] + m[2] + m[2];
    const R = parseInt(m.slice(0, 2), 16) / 255;
    const G = parseInt(m.slice(2, 4), 16) / 255;
    const B = parseInt(m.slice(4, 6), 16) / 255;
    const mx = Math.max(R, G, B);
    const mn = Math.min(R, G, B);
    const d = mx - mn;
    let h = 0;
    let s = 0;
    const l = (mx + mn) / 2;
    if (d) {
      s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn);
      h = mx === R
        ? (G - B) / d + (G < B ? 6 : 0)
        : mx === G
          ? (B - R) / d + 2
          : (R - G) / d + 4;
      h *= 60;
    }
    return [h, s, l];
  }

  function hslCss(h, s, l) {
    return `hsl(${h.toFixed(1)} ${(s * 100).toFixed(1)}% ${(l * 100).toFixed(1)}%)`;
  }

  function hslToRgb(h, s, l) {
    const c = (1 - Math.abs(2 * l - 1)) * s;
    const hp = (((h % 360) + 360) % 360) / 60;
    const x = c * (1 - Math.abs((hp % 2) - 1));
    let r = 0;
    let g = 0;
    let b = 0;
    if (hp < 1) [r, g, b] = [c, x, 0];
    else if (hp < 2) [r, g, b] = [x, c, 0];
    else if (hp < 3) [r, g, b] = [0, c, x];
    else if (hp < 4) [r, g, b] = [0, x, c];
    else if (hp < 5) [r, g, b] = [x, 0, c];
    else [r, g, b] = [c, 0, x];
    const m = l - c / 2;
    return [Math.round((r + m) * 255), Math.round((g + m) * 255), Math.round((b + m) * 255)];
  }

  function relLum([r, g, b]) {
    const lin = (v) => {
      v /= 255;
      return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
  }

  function contrastRgb(a, b) {
    const l1 = relLum(a);
    const l2 = relLum(b);
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
  }

  function normalizeCustomSettings(input) {
    const o = typeof input === "string"
      ? { accent: input }
      : input && typeof input === "object"
        ? input
        : {};
    const accent = /^#[0-9a-fA-F]{6}$/.test(o.accent || "")
      ? o.accent
      : /^#[0-9a-fA-F]{3}$/.test(o.accent || "")
        ? o.accent
        : DEFAULT_CUSTOM_SETTINGS.accent;
    return {
      accent,
      mode: o.mode === "light" ? "light" : "dark",
      hueShift: clamp(Number(o.hueShift) || 0, -60, 60),
      saturation: clamp(Number(o.saturation) || 1, 0.4, 1.6),
      brightness: clamp(Number(o.brightness) || 1, 0.75, 1.25),
    };
  }

  const LIGHTNESS = {
    dark: { bg: 0.13, surface: 0.17, hover: 0.22, border: 0.28, muted: 0.62, dim: 0.52, text: 0.85, text2: 0.91, bright: 0.96 },
    light: { bg: 0.97, surface: 0.93, hover: 0.88, border: 0.79, muted: 0.4, dim: 0.48, text: 0.34, text2: 0.24, bright: 0.12 },
  };

  function deriveCustomPalette(input) {
    const cfg = normalizeCustomSettings(input);
    const [h, rawS, rawL] = hexToHsl(cfg.accent);
    const s = clamp(rawS, 0.06, 0.5);
    const hl = clamp(rawL, 0.05, 0.95);
    const light = cfg.mode === "light";
    const L = LIGHTNESS[light ? "light" : "dark"];
    const dir = light ? -1 : 1;

    const bgH = ((h + cfg.hueShift) % 360 + 360) % 360;
    const surfS = (mult) => clamp(s * mult * cfg.saturation, 0, 0.9);
    const bgL = light ? clamp(L.bg * cfg.brightness, 0.78, 1) : clamp(L.bg * cfg.brightness, 0.04, 0.38);
    const surfaceL = light ? clamp(L.surface * cfg.brightness, 0.72, 0.98) : clamp(L.surface * cfg.brightness, 0.06, 0.42);
    const hoverL = light ? clamp(L.hover * cfg.brightness, 0.66, 0.97) : clamp(L.hover * cfg.brightness, 0.09, 0.46);
    const borderL = light ? clamp(L.border * cfg.brightness, 0.58, 0.96) : clamp(L.border * cfg.brightness, 0.12, 0.52);
    const borderStrongL = light ? clamp(borderL + 0.06, 0.58, 0.96) : clamp(borderL + 0.08, 0.12, 0.52);

    const hsl = (hh, ss, ll) => hslCss(hh, ss, ll);
    const rgbVar = (hh, ss, ll) => hslToRgb(hh, ss, ll).join(",");
    const bgRgb = hslToRgb(bgH, surfS(0.45), bgL);
    const surfaceRgb = hslToRgb(bgH, surfS(0.5), surfaceL);
    const TARGET = 4.75;

    const onPrimary = light ? "#FFFFFF" : "#0B0B0F";
    const onPrimaryRgb = light ? [255, 255, 255] : [11, 11, 15];

    const textL = (hh, ss, startL, target = TARGET) => {
      let ll = clamp(startL, 0.05, 0.95);
      while (ll > 0.04 && ll < 0.96 && contrastRgb(hslToRgb(hh, ss, ll), surfaceRgb) < target) {
        ll += dir * 0.02;
      }
      return ll;
    };
    const fillL = (hh, ss, startL) => {
      let ll = clamp(startL, 0.05, 0.95);
      let guard = 0;
      while (guard++ < 100 && contrastRgb(hslToRgb(hh, ss, ll), onPrimaryRgb) < TARGET) {
        const next = ll + dir * 0.02;
        if (next > 0.95 || next < 0.05) break;
        ll = next;
      }
      return ll;
    };

    const primaryL = hl < 0.55 ? 0.68 : clamp(hl, 0.55, 0.75);
    const primarySolvedL = textL(h, clamp(s, 0.3, 0.75), primaryL);
    const strongL = fillL(h, clamp(s, 0.3, 0.7), 0.36);
    const strongHoverL = clamp(strongL + dir * 0.06, 0.05, 0.95);
    const dangerL = fillL(6, 0.72, 0.4);
    const textTokL = textL(bgH, surfS(0.15), L.text);

    const tokens = {
      "--c-bg": hsl(bgH, surfS(0.45), bgL),
      "--c-surface": hsl(bgH, surfS(0.5), surfaceL),
      "--c-hover": hsl(bgH, surfS(0.55), hoverL),
      "--c-border": hsl(bgH, surfS(0.6), borderL),
      "--c-border-strong": hsl(bgH, surfS(0.6), borderStrongL),
      "--c-muted": hsl(bgH, surfS(0.3), textL(bgH, surfS(0.3), L.muted)),
      "--c-text-dim": hsl(bgH, surfS(0.3), textL(bgH, surfS(0.3), L.dim, 4)),
      "--c-text": hsl(bgH, surfS(0.15), textTokL),
      "--c-text-2": hsl(bgH, surfS(0.12), textL(bgH, surfS(0.12), L.text2)),
      "--c-text-bright": hsl(bgH, surfS(0.1), textL(bgH, surfS(0.1), L.bright)),
      "--c-primary": hsl(h, clamp(s, 0.3, 0.75), primarySolvedL),
      "--c-primary-strong": hsl(h, clamp(s, 0.3, 0.7), strongL),
      "--c-primary-strong-hover": hsl(h, clamp(s, 0.3, 0.7), strongHoverL),
      "--c-info": hsl((h + 190) % 360, 0.55, textL((h + 190) % 360, 0.55, 0.66)),
      "--c-teal": hsl((h + 150) % 360, 0.5, textL((h + 150) % 360, 0.5, 0.64)),
      "--c-success": hsl((h + 120) % 360, 0.5, textL((h + 120) % 360, 0.5, 0.66)),
      "--c-purple": hsl((h + 280) % 360, 0.5, textL((h + 280) % 360, 0.5, 0.7)),
      "--c-danger": hsl(6, 0.72, dangerL),
      "--c-danger-hover": hsl(6, 0.72, Math.min(dangerL + 0.08, 0.6)),
      "--c-danger-text": hsl(6, 0.72, textL(6, 0.72, 0.66)),
      "--c-warning": hsl(45, 0.75, textL(45, 0.75, 0.64)),
      "--c-on-primary": onPrimary,
      "--c-bg-rgb": rgbVar(bgH, surfS(0.45), bgL),
      "--c-surface-rgb": rgbVar(bgH, surfS(0.5), surfaceL),
      "--c-border-rgb": rgbVar(bgH, surfS(0.6), borderL),
      "--c-text-rgb": rgbVar(bgH, surfS(0.15), textTokL),
      "--c-primary-rgb": rgbVar(h, clamp(s, 0.3, 0.75), primarySolvedL),
      "--c-primary-strong-rgb": rgbVar(h, clamp(s, 0.3, 0.7), strongL),
      "--c-success-rgb": rgbVar((h + 120) % 360, 0.5, 0.66),
      "--c-danger-rgb": rgbVar(6, 0.72, 0.66),
      "--c-warning-rgb": rgbVar(45, 0.75, 0.64),
    };
    return { tokens, mode: light ? "light" : "dark" };
  }

  function readLS(key, fallback) {
    try {
      return localStorage.getItem(key) ?? fallback;
    } catch {
      return fallback;
    }
  }

  function writeLS(key, value) {
    try {
      localStorage.setItem(key, value);
    } catch {}
  }

  function themeById(id) {
    return THEMES.find((t) => t.id === id) || THEMES[0];
  }

  function readSavedTheme() {
    const id = readLS(STORAGE_KEYS.theme, "neon");
    return THEMES.some((t) => t.id === id) ? id : "neon";
  }

  function readCustomSettings() {
    try {
      const raw = localStorage.getItem(STORAGE_KEYS.custom);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object") return normalizeCustomSettings(parsed);
      }
    } catch {}
    return normalizeCustomSettings(null);
  }

  function writeCustomSettings(cfg) {
    writeLS(STORAGE_KEYS.custom, JSON.stringify(cfg));
  }

  function persistCustomTokens(mode, tokens) {
    writeLS(STORAGE_KEYS.tokens, JSON.stringify({ mode, tokens }));
  }

  function applyCustomTokens(cfg) {
    const { tokens, mode } = deriveCustomPalette(cfg);
    if (typeof document === "undefined") return { tokens, mode };
    const root = document.documentElement;
    for (const [key, value] of Object.entries(tokens)) root.style.setProperty(key, value);
    root.setAttribute("data-custom-color", cfg.accent);
    if (root.getAttribute("data-theme") === "custom") root.style.colorScheme = mode;
    persistCustomTokens(mode, tokens);
    return { tokens, mode };
  }

  function applyTheme(id, { persist = true } = {}) {
    const theme = themeById(id);
    if (typeof document === "undefined") return theme.id;
    const root = document.documentElement;
    root.setAttribute("data-theme", theme.id);
    root.style.colorScheme = theme.mode;
    if (theme.id === "custom") {
      const applied = applyCustomTokens(readCustomSettings());
      root.style.colorScheme = applied.mode;
    }
    if (persist) writeLS(STORAGE_KEYS.theme, theme.id);
    return theme.id;
  }

  function setCustomTheme(settings) {
    const cfg = normalizeCustomSettings(settings);
    writeCustomSettings(cfg);
    if (typeof document !== "undefined") applyCustomTokens(cfg);
    return cfg;
  }

  function initTheme() {
    if (typeof document === "undefined") return;
    applyTheme(readSavedTheme(), { persist: false });
  }

  const state = {
    activeId: "neon",
    custom: normalizeCustomSettings(null),
    menuOpen: false,
    editorOpen: false,
  };

  let mounted = false;

  function start() {
    if (mounted || typeof document === "undefined") return;
    mounted = true;

    const root = document.getElementById("themeSwitcher");
    if (!root) return;
    const swatches = document.getElementById("themeSwatches");
    const menuBtn = document.getElementById("themeMenuBtn");
    const editor = document.getElementById("themeEditor");
    const accentInput = document.getElementById("themeAccent");
    const hueInput = document.getElementById("themeHue");
    const satInput = document.getElementById("themeSat");
    const brightInput = document.getElementById("themeBright");
    const hueVal = document.getElementById("themeHueVal");
    const satVal = document.getElementById("themeSatVal");
    const brightVal = document.getElementById("themeBrightVal");
    const resetBtn = document.getElementById("themeReset");
    const closeBtn = document.getElementById("themeEditorClose");
    const modeButtons = [...root.querySelectorAll("[data-mode]")];

    state.activeId = readSavedTheme();
    state.custom = readCustomSettings();

    function swatchFor(theme) {
      return theme.id === "custom" ? state.custom.accent : theme.swatch;
    }

    function renderSwatches() {
      swatches.innerHTML = "";
      let previousGroup = null;
      for (const theme of THEMES) {
        if (previousGroup !== null && previousGroup !== theme.group) {
          const div = document.createElement("span");
          div.className = "theme-switcher-divider";
          div.setAttribute("aria-hidden", "true");
          swatches.appendChild(div);
        }
        previousGroup = theme.group;
        const button = document.createElement("button");
        button.type = "button";
        button.className = "swatch" + (state.activeId === theme.id ? " active" : "");
        button.dataset.theme = theme.id;
        button.style.setProperty("--swatch-color", swatchFor(theme));
        button.title = theme.name;
        button.setAttribute("aria-label", `${theme.name} theme`);
        button.setAttribute("aria-pressed", state.activeId === theme.id ? "true" : "false");
        button.addEventListener("click", () => chooseTheme(theme));
        swatches.appendChild(button);
      }
    }

    function syncEditor() {
      accentInput.value = state.custom.accent;
      hueInput.value = state.custom.hueShift;
      satInput.value = Math.round(state.custom.saturation * 100);
      brightInput.value = Math.round(state.custom.brightness * 100);
      hueVal.textContent = state.custom.hueShift > 0 ? `+${state.custom.hueShift}` : String(state.custom.hueShift);
      satVal.textContent = `${Math.round(state.custom.saturation * 100)}%`;
      brightVal.textContent = `${Math.round(state.custom.brightness * 100)}%`;
      for (const button of modeButtons) button.classList.toggle("active", button.dataset.mode === state.custom.mode);
    }

    function openEditor() {
      editor.hidden = false;
      state.editorOpen = true;
      syncEditor();
      accentInput.focus();
    }

    function closeEditor() {
      editor.hidden = true;
      state.editorOpen = false;
    }

    function closeMenu() {
      root.classList.remove("open");
      state.menuOpen = false;
      menuBtn.setAttribute("aria-expanded", "false");
    }

    function toggleMenu() {
      state.menuOpen = !state.menuOpen;
      root.classList.toggle("open", state.menuOpen);
      menuBtn.setAttribute("aria-expanded", state.menuOpen ? "true" : "false");
      if (!state.menuOpen) closeEditor();
    }

    function chooseTheme(theme) {
      state.activeId = applyTheme(theme.id);
      closeMenu();
      renderSwatches();
      if (theme.id === "custom") {
        openEditor();
      } else {
        closeEditor();
      }
    }

    function commitCustom(next) {
      state.custom = setCustomTheme(next);
      syncEditor();
      renderSwatches();
      if (state.activeId !== "custom") state.activeId = applyTheme("custom");
    }

    accentInput.addEventListener("input", () => commitCustom({ ...state.custom, accent: accentInput.value }));
    hueInput.addEventListener("input", () => commitCustom({ ...state.custom, hueShift: Number(hueInput.value) }));
    satInput.addEventListener("input", () => commitCustom({ ...state.custom, saturation: Number(satInput.value) / 100 }));
    brightInput.addEventListener("input", () => commitCustom({ ...state.custom, brightness: Number(brightInput.value) / 100 }));
    for (const button of modeButtons) {
      button.addEventListener("click", () => commitCustom({ ...state.custom, mode: button.dataset.mode }));
    }
    resetBtn.addEventListener("click", () => commitCustom({ ...DEFAULT_CUSTOM_SETTINGS }));
    closeBtn.addEventListener("click", () => {
      closeEditor();
      const customBtn = swatches.querySelector('[data-theme="custom"]');
      if (customBtn) customBtn.focus();
    });
    menuBtn.addEventListener("click", toggleMenu);

    document.addEventListener("pointerdown", (event) => {
      if (!root.contains(event.target)) {
        closeMenu();
        closeEditor();
      }
    }, true);

    document.addEventListener("keydown", (event) => {
      if (event.key !== "Escape") return;
      if (state.editorOpen) {
        closeEditor();
      } else if (state.menuOpen) {
        closeMenu();
      }
    });

    renderSwatches();
    syncEditor();
  }

  document.addEventListener("DOMContentLoaded", () => {
    initTheme();
    start();
  });
})();
