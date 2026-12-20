import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

let starting = false;
let pid = null;

function powershellPath() {
  const root = process.env.SystemRoot || process.env.windir || "C:\\Windows";
  const candidate = path.join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  return fs.existsSync(candidate) ? candidate : "powershell.exe";
}

// One Start-Process argument: double-quoted, inner double quotes dropped (none of ours need them).
const arg = (value) => `"${String(value).replace(/"/g, "")}"`;
// A PowerShell single-quoted string literal.
const lit = (value) => `'${String(value).replace(/'/g, "''")}'`;

/**
 * Starts the tray icon process and calls `onPid` with its PID.
 *
 * The tray is launched through `Start-Process`, like `cli.mjs` launches this server, so it is not a
 * direct child. A direct child sits in Node's kill-on-exit job and dies with the server, which leaves a
 * dead icon in the notification area. `detached: true` is no help: PowerShell started without a console
 * exits before running the script. The tray instead watches this server's PID and removes its own icon
 * within a second of the server ending, however it ends.
 */
export function startTray({ rootDir, port, title, token, dataDir }, onPid = () => {}) {
  if (process.platform !== "win32") return;
  if (process.env.MOCKUP_HUB_TRAY === "0") return;
  if (starting || pid) return;

  const script = path.join(rootDir, "lib", "tray.ps1");
  if (!fs.existsSync(script)) return;

  const trayArgs = [
    "-NoProfile",
    "-NonInteractive",
    "-ExecutionPolicy", "Bypass",
    "-WindowStyle", "Hidden",
    "-File", arg(script),
    "-Port", String(port),
    "-ServerPid", String(process.pid),
    "-Title", arg(title || "Mockup Hub"),
    "-Token", arg(token),
    "-DataDir", arg(dataDir),
  ].join(" ");
  const launcher =
    `$p = Start-Process -FilePath ${lit(powershellPath())} -ArgumentList ${lit(trayArgs)} ` +
    `-WorkingDirectory ${lit(rootDir)} -WindowStyle Hidden -PassThru; [Console]::Out.Write($p.Id)`;

  starting = true;
  let out = "";
  try {
    const child = spawn(powershellPath(), ["-NoProfile", "-NonInteractive", "-Command", launcher], {
      cwd: rootDir,
      stdio: ["ignore", "pipe", "ignore"],
      windowsHide: true,
    });
    child.stdout.on("data", (chunk) => { out += chunk; });
    child.on("error", () => { starting = false; });
    child.on("close", () => {
      starting = false;
      const id = Number(out.trim());
      if (Number.isInteger(id) && id > 0) {
        pid = id;
        onPid(id);
      }
    });
  } catch {
    starting = false;
  }
}

export function trayPid() {
  return pid;
}

/**
 * Forgets the tray without killing it: the tray sees this server end and closes its icon itself.
 * `cli.mjs stop` kills a tray that is still there a few seconds later.
 */
export function stopTray() {
  pid = null;
}
