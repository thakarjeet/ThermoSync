import { spawn } from "node:child_process";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
let apiProcess = null;
let viteProcess = null;

function checkApi() {
  return new Promise((resolve) => {
    const request = http.get("http://127.0.0.1:3001/api/status", (response) => {
      response.resume();
      resolve(response.statusCode === 200);
    });
    request.setTimeout(500, () => {
      request.destroy();
      resolve(false);
    });
    request.on("error", () => resolve(false));
  });
}

function postJson(pathname) {
  return new Promise((resolve) => {
    const request = http.request(
      {
        hostname: "127.0.0.1",
        port: 3001,
        path: pathname,
        method: "POST",
        headers: { "Content-Length": "0" }
      },
      (response) => {
        response.resume();
        resolve(response.statusCode >= 200 && response.statusCode < 300);
      }
    );
    request.setTimeout(1000, () => {
      request.destroy();
      resolve(false);
    });
    request.on("error", () => resolve(false));
    request.end();
  });
}

async function startApi() {
  if (await checkApi()) {
    console.log("[ThermoSync] Local API already running on port 3001.");
    await postJson("/api/demo/bootstrap");
    return;
  }

  if (process.platform === "win32") {
    const stopCommand =
      "$listeners = Get-NetTCPConnection -LocalPort 3001 -State Listen -ErrorAction SilentlyContinue;" +
      "foreach ($listener in $listeners) {" +
      " $processId = $listener.OwningProcess;" +
      " if ($processId -gt 0) { Stop-Process -Id $processId -Force -ErrorAction SilentlyContinue }" +
      "}";
    await new Promise((resolve) => {
      const cleaner = spawn("powershell.exe", ["-NoProfile", "-Command", stopCommand], {
        cwd: repoRoot,
        stdio: "ignore",
        windowsHide: true
      });
      cleaner.once("exit", () => resolve());
      cleaner.once("error", () => resolve());
    });
    await new Promise((resolve) => setTimeout(resolve, 750));
  }

  const candidates =
    process.platform === "win32"
      ? [
          { command: "python", args: [] },
          { command: "py", args: ["-3"] }
        ]
      : [
          { command: "python3", args: [] },
          { command: "python", args: [] }
        ];

  for (const candidate of candidates) {
    const child = spawn(
      candidate.command,
      [...candidate.args, path.join(repoRoot, "backend", "local_server.py"), "3001"],
      {
        cwd: repoRoot,
        stdio: "inherit",
        windowsHide: true,
        env: {
          ...process.env,
          THERMOSYNC_STORE: "file",
          THERMOSYNC_DEMO_TOOLS: process.env.THERMOSYNC_DEMO_TOOLS || "true"
        }
      }
    );

    child.once("error", () => {});
    for (let attempt = 0; attempt < 20; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 500));
      if (await checkApi()) {
        apiProcess = child;
        console.log("[ThermoSync] Local API started on port 3001.");
        await postJson("/api/demo/bootstrap");
        return;
      }
    }
    if (!child.killed) child.kill();
  }

  throw new Error("Could not start the local API. Install Python 3 and try again.");
}

function stopChildren() {
  if (viteProcess && !viteProcess.killed) viteProcess.kill();
  if (apiProcess && !apiProcess.killed) apiProcess.kill();
}

process.on("SIGINT", () => {
  stopChildren();
  process.exit(0);
});
process.on("SIGTERM", () => {
  stopChildren();
  process.exit(0);
});

await startApi();

viteProcess = spawn(
  process.execPath,
  [path.join(repoRoot, "node_modules", "vite", "bin", "vite.js"), "--host", "0.0.0.0", ...process.argv.slice(2)],
  {
    cwd: repoRoot,
    stdio: "inherit",
    env: process.env,
    windowsHide: true
  }
);

viteProcess.once("exit", (code) => {
  stopChildren();
  process.exit(code ?? 0);
});
