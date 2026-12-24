import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createStore } from "./lib/store.mjs";
import { startTray, stopTray } from "./lib/tray.mjs";

const rootDir = path.dirname(fileURLToPath(import.meta.url));
const store = createStore(rootDir);
const publicDir = path.join(rootDir, "public");
const dataDir = path.join(rootDir, "data");
const pidPath = path.join(dataDir, "hub.pid");
const trayPidPath = path.join(dataDir, "hub.tray.pid");
const shutdownToken = randomBytes(16).toString("hex");
let shuttingDown = false;

function cleanupPid() {
  try {
    if (fs.readFileSync(pidPath, "utf8").trim() === String(process.pid)) fs.unlinkSync(pidPath);
  } catch {}
  // Only this server writes hub.tray.pid, and only after hub.pid, so it goes with it.
  try {
    if (!fs.existsSync(pidPath)) fs.rmSync(trayPidPath, { force: true });
  } catch {}
}

function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  stopTray();
  cleanupPid();
  process.exit(0);
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".woff2": "font/woff2",
  ".ico": "image/x-icon",
};

function sendJson(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(text),
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(text);
}

function sendFile(res, abs, status = 200) {
  try {
    const stat = fs.statSync(abs);
    if (!stat.isFile()) throw new Error("not a file");
    res.writeHead(status, {
      "Content-Type": MIME[path.extname(abs).toLowerCase()] || "application/octet-stream",
      "Content-Length": stat.size,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    });
    fs.createReadStream(abs).pipe(res);
  } catch {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" }).end("Not found");
  }
}

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 1_000_000) throw new Error("body too large");
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new Error("invalid JSON body");
  }
}

function statusFor(err) {
  if (err && Number.isInteger(err.status)) return err.status;
  return /not found|required|must|unknown|can't|locked|no picked winner|no rated|select at least|already exists|too long|no active groups|choose a mockup|can only queue|no groups are queued|not queued|has no |say what|nothing to update|baseline|set the project|out of range|too large|invalid JSON/i.test(
    err?.message || ""
  )
    ? 400
    : 500;
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, "http://127.0.0.1");
  let pathname;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" }).end("Bad request");
    return;
  }

  if (req.method === "OPTIONS") {
    res.writeHead(204).end();
    return;
  }

  try {
    if (pathname === "/api/health") {
      return sendJson(res, 200, { ok: true, title: store.config().title, pid: process.pid });
    }

    if (pathname === "/api/shutdown" && req.method === "POST") {
      if (req.headers["x-hub-token"] !== shutdownToken) {
        return sendJson(res, 403, { error: "forbidden" });
      }
      sendJson(res, 200, { ok: true });
      setTimeout(shutdown, 60);
      return;
    }

    if (pathname === "/api/state" && req.method === "GET") {
      return sendJson(res, 200, store.snapshot());
    }

    if (pathname === "/api/projects" && req.method === "GET") {
      const snap = store.snapshot();
      return sendJson(res, 200, {
        title: snap.title,
        port: snap.port,
        projects: snap.projects.map((p) => ({
          id: p.id,
          name: p.name,
          slug: p.slug,
          groups: p.groups.map((g) => ({
            id: g.id,
            name: g.name,
            hibernated: g.hibernated,
            unread: g.unread,
            generationCount: g.generationCount,
          })),
        })),
      });
    }

    if (pathname === "/api/projects" && req.method === "POST") {
      const body = await readBody(req);
      return sendJson(res, 200, store.createProject(body));
    }

    let match = pathname.match(/^\/api\/projects\/([^/]+)$/);
    if (match && (req.method === "PATCH" || req.method === "PUT")) {
      const body = await readBody(req);
      return sendJson(res, 200, store.updateProject(match[1], body));
    }

    match = pathname.match(/^\/api\/projects\/([^/]+)\/groups$/);
    if (match && req.method === "POST") {
      const body = await readBody(req);
      return sendJson(res, 200, store.addGroup(match[1], body.name, { sourceMockupIds: body.sourceMockupIds }));
    }

    match = pathname.match(/^\/api\/projects\/([^/]+)\/groups\/([^/]+)\/fidelity$/);
    if (match && req.method === "POST") {
      const body = await readBody(req);
      return sendJson(res, 200, store.setGroupFidelity(match[1], match[2], body.fidelity));
    }

    match = pathname.match(/^\/api\/projects\/([^/]+)\/groups\/([^/]+)\/reference$/);
    if (match && req.method === "POST") {
      const body = await readBody(req);
      return sendJson(res, 200, store.setGroupReference(match[1], match[2], body.mockupId ?? null));
    }

    match = pathname.match(/^\/api\/projects\/([^/]+)\/rules$/);
    if (match && req.method === "POST") {
      const body = await readBody(req);
      return sendJson(res, 200, store.addRule(match[1], { text: body.text, groupId: body.groupId }));
    }

    match = pathname.match(/^\/api\/projects\/([^/]+)\/rules\/([^/]+)$/);
    if (match && req.method === "DELETE") {
      return sendJson(res, 200, store.removeRule(match[1], match[2]));
    }

    match = pathname.match(/^\/api\/projects\/([^/]+)\/groups\/([^/]+)\/(hibernate|restore|queue|unqueue)$/);
    if (match && req.method === "POST") {
      const [, projectId, groupId, action] = match;
      const body = action === "queue" ? await readBody(req) : {};
      let result;
      if (action === "hibernate") result = store.hibernateGroup(projectId, groupId);
      else if (action === "restore") result = store.restoreGroup(projectId, groupId);
      else if (action === "queue") result = store.queueForImplementation(projectId, groupId, body.mockupId);
      else result = store.unqueueForImplementation(projectId, groupId);
      return sendJson(res, 200, result);
    }

    match = pathname.match(/^\/api\/mockups\/([^/]+)\/keep\/([^/]+)$/);
    if (match && req.method === "DELETE") {
      return sendJson(res, 200, store.removeKeep(match[1], match[2]));
    }

    match = pathname.match(/^\/api\/mockups\/([^/]+)\/(verdict|rating|feedback|keep|pick|unpick)$/);
    if (match && req.method === "POST") {
      const [, mockupId, action] = match;
      const body = await readBody(req);
      let result;
      if (action === "verdict") result = store.setVerdict(mockupId, body.verdict ?? null);
      else if (action === "rating") result = store.setRating(mockupId, body.stars ?? null);
      else if (action === "feedback") result = store.addFeedback(mockupId, body.text, body.pin);
      else if (action === "keep") result = store.addKeep(mockupId, { label: body.label, pin: body.pin });
      else if (action === "unpick") result = store.unpickWinner(mockupId);
      else result = store.pickWinner(mockupId);
      return sendJson(res, 200, result);
    }

    match = pathname.match(/^\/api\/projects\/([^/]+)\/iterations$/);
    if (match && req.method === "POST") {
      const body = await readBody(req);
      return sendJson(res, 200, store.saveIteration(match[1], body));
    }

    match = pathname.match(/^\/api\/projects\/([^/]+)\/implementation$/);
    if (match && req.method === "POST") {
      return sendJson(res, 200, store.saveImplementation(match[1]));
    }

    match = pathname.match(/^\/api\/projects\/([^/]+)\/iteration-prompt$/);
    if (match && req.method === "GET") {
      const prompt = store.iterationPrompt(match[1]);
      if (!prompt) return sendJson(res, 404, { error: "iteration prompt not found" });
      return sendJson(res, 200, prompt);
    }

    if (pathname === "/api/scan" && req.method === "POST") {
      const info = store.scan(true);
      const state = store.snapshot();
      return sendJson(res, 200, { ...state, scan: info });
    }

    if (pathname === "/api/migrate" && req.method === "POST") {
      const body = await readBody(req);
      const result = store.migrate(Boolean(body.force));
      return sendJson(res, 200, { ...store.snapshot(), migrate: result });
    }

    if (pathname.startsWith("/api/")) {
      return sendJson(res, 404, { error: "unknown endpoint" });
    }

    if (pathname.startsWith("/projects/")) {
      const rest = pathname.slice("/projects/".length);
      const slash = rest.indexOf("/");
      if (slash <= 0) return sendJson(res, 404, { error: "not found" });
      const slug = rest.slice(0, slash);
      const rel = rest.slice(slash + 1);
      const abs = store.resolveProjectFile(slug, rel);
      if (!abs) return sendJson(res, 404, { error: "project file not found" });
      return sendFile(res, abs);
    }

    // static UI
    const rel = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
    const abs = path.resolve(publicDir, rel);
    if (abs !== publicDir && !abs.startsWith(publicDir + path.sep)) {
      res.writeHead(403).end("Forbidden");
      return;
    }
    if (!fs.existsSync(abs)) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" }).end("Not found");
      return;
    }
    return sendFile(res, abs);
  } catch (err) {
    sendJson(res, statusFor(err), { error: err.message || "server error" });
  }
});

const port = store.port();
server.listen(port, "127.0.0.1", () => {
  try {
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(pidPath, String(process.pid));
  } catch {}
  const projects = store.snapshot().projects;
  console.log("");
  console.log("  Mockup Hub  ->  http://localhost:" + port);
  console.log("  projects: " + (projects.length ? projects.map((p) => p.id).join(", ") : "(none yet)"));
  console.log("  data: " + path.join(rootDir, "data", "state.json"));
  console.log("  Ctrl+C to stop");
  console.log("");
  try { fs.rmSync(trayPidPath, { force: true }); } catch {}
  startTray({
    rootDir,
    port,
    title: store.config().title,
    token: shutdownToken,
    dataDir,
  }, (tray) => {
    if (shuttingDown) return;
    try { fs.writeFileSync(trayPidPath, String(tray)); } catch {}
  });
});

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
process.on("exit", () => { stopTray(); cleanupPid(); });
