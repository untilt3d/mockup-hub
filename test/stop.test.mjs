import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const hubDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

/** A throwaway hub (code copied, empty data) so the real hub and its data are never touched. */
async function sandbox(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mockup-hub-stop-"));
  for (const name of ["cli.mjs", "server.mjs", "lib", "public"]) {
    fs.cpSync(path.join(hubDir, name), path.join(root, name), { recursive: true });
  }
  fs.mkdirSync(path.join(root, "data"), { recursive: true });
  const port = await freePort();
  fs.writeFileSync(path.join(root, "hub.config.json"), JSON.stringify({ title: "Stop Test", port }));
  const children = [];
  t.after(() => {
    for (const child of children) { try { child.kill(); } catch {} }
    fs.rmSync(root, { recursive: true, force: true });
  });
  return { root, port, children, data: path.join(root, "data") };
}

const alive = (pid) => {
  try { process.kill(pid, 0); return true; } catch (err) { return err.code === "EPERM"; }
};

async function until(check, timeoutMs = 8000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (await check()) return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  return false;
}

function stop(root) {
  return spawnSync(process.execPath, [path.join(root, "cli.mjs"), "stop"], {
    cwd: root,
    encoding: "utf8",
    windowsHide: true,
    timeout: 20000,
  });
}

test("stop ends the server and removes its PID files", async (t) => {
  const box = await sandbox(t);
  const server = spawn(process.execPath, [path.join(box.root, "server.mjs")], {
    cwd: box.root,
    stdio: "ignore",
    windowsHide: true,
    env: { ...process.env, MOCKUP_HUB_TRAY: "0" },
  });
  box.children.push(server);
  const pidFile = path.join(box.data, "hub.pid");
  assert.ok(await until(() => fs.existsSync(pidFile)), "server wrote hub.pid");

  const result = stop(box.root);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /stopped hub/);
  assert.ok(await until(() => !alive(server.pid)), "server process is gone");
  assert.equal(fs.existsSync(pidFile), false);
  assert.equal(fs.existsSync(path.join(box.data, "hub.tray.pid")), false);
});

test("stop cleans up stale PID files", async (t) => {
  const box = await sandbox(t);
  // A PID that is not running: start and finish a process, then reuse its number.
  const done = spawnSync(process.execPath, ["-e", "0"]);
  fs.writeFileSync(path.join(box.data, "hub.pid"), String(done.pid));
  fs.writeFileSync(path.join(box.data, "hub.tray.pid"), String(done.pid));

  const result = stop(box.root);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /not running/);
  assert.equal(fs.existsSync(path.join(box.data, "hub.pid")), false);
  assert.equal(fs.existsSync(path.join(box.data, "hub.tray.pid")), false);
});

test("stop leaves a reused tray PID alone when it is not PowerShell", { skip: process.platform !== "win32" }, async (t) => {
  const box = await sandbox(t);
  const other = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], { stdio: "ignore", windowsHide: true });
  box.children.push(other);
  fs.writeFileSync(path.join(box.data, "hub.tray.pid"), String(other.pid));

  const result = stop(box.root);
  assert.equal(result.status, 0, result.stderr);
  assert.ok(alive(other.pid), "a node process listed as the tray is not killed");
  assert.equal(fs.existsSync(path.join(box.data, "hub.tray.pid")), false);
});
