import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

let trayChild = null;

function powershellPath() {
  const root = process.env.SystemRoot || process.env.windir || "C:\\Windows";
  const candidate = path.join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  return fs.existsSync(candidate) ? candidate : "powershell.exe";
}

export function startTray({ rootDir, port, title, token, dataDir }) {
  if (process.platform !== "win32") return null;
  if (process.env.MOCKUP_HUB_TRAY === "0") return null;
  if (trayChild) return trayChild;

  const script = path.join(rootDir, "lib", "tray.ps1");
  if (!fs.existsSync(script)) return null;

  try {
    trayChild = spawn(
      powershellPath(),
      [
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy", "Bypass",
        "-WindowStyle", "Hidden",
        "-File", script,
        "-Port", String(port),
        "-ServerPid", String(process.pid),
        "-Title", String(title || "Mockup Hub"),
        "-Token", String(token),
        "-DataDir", dataDir,
      ],
      {
        cwd: rootDir,
        stdio: "ignore",
        windowsHide: true,
        detached: false,
      }
    );
    trayChild.on("exit", () => { trayChild = null; });
    trayChild.on("error", () => { trayChild = null; });
    trayChild.unref();
    return trayChild;
  } catch {
    trayChild = null;
    return null;
  }
}

export function stopTray() {
  const child = trayChild;
  trayChild = null;
  if (!child) return;
  try { child.kill(); } catch {}
}
