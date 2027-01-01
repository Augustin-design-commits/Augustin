// Extension: project-canvas
// A project status dashboard.
//
// extension.json declares this canvas and its actions, so the canvas is listed
// without starting this process; the process starts when the canvas is first
// opened. This entry point registers the canvas from that same declaration, so
// the two cannot drift apart: declare the canvas's actions and input schemas in
// extension.json, and add a handler below for each declared action. To add
// another canvas, declare it in extension.json and register it with its own
// createCanvas call below; every declared canvas must be registered.
// extension.json accepts only the $schema, schemaVersion, version, initialization,
// tools, canvases, and commands fields; any other field turns on-demand loading
// off.
//
// This single-file skeleton is a starting point. For more complex canvases
// (multiple actions with non-trivial logic, shared state, a custom renderer,
// etc.) prefer splitting things out: move each action handler into its own
// function, extract `open`/`onClose` into helpers, and pull large units
// (renderer assets, schema definitions, shared utilities) into sibling files
// imported from this entry point. Keep extension.mjs focused on wiring.

import { createServer } from "node:http";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { joinSession, createCanvas } from "@microsoft/copilot-sdk/extension";
import manifest from "./extension.json" with { type: "json" };

const execFileAsync = promisify(execFile);
const servers = new Map();

async function getGitStatus(workingDirectory) {
    if (!workingDirectory) {
        return { branch: "Unknown", dirty: false, files: [], error: "Working directory unavailable" };
    }

    try {
        const [branchResult, statusResult] = await Promise.all([
            execFileAsync("git", ["-C", workingDirectory, "branch", "--show-current"]),
            execFileAsync("git", ["-C", workingDirectory, "status", "--porcelain"]),
        ]);
        const branch = branchResult.stdout.trim() || "Detached HEAD";
        const files = statusResult.stdout
            .trim()
            .split(/\r?\n/)
            .filter(Boolean)
            .map((line) => ({ code: line.slice(0, 2).trim(), path: line.slice(3) }));
        return { branch, dirty: files.length > 0, files };
    } catch (error) {
        return {
            branch: "Unavailable",
            dirty: false,
            files: [],
            error: error.stderr?.trim() || error.message,
        };
    }
}

// One local HTTP server per open canvas instance. Each instance gets its own
// ephemeral port so multiple canvases do not collide.
function renderHtml(instanceId, status) {
    const fileRows = status.files.length
        ? status.files.map((file) => `
            <tr>
              <td><code>${escapeHtml(file.code)}</code></td>
              <td>${escapeHtml(file.path)}</td>
            </tr>`).join("")
        : `<tr><td colspan="2" class="clean">Working tree clean</td></tr>`;

    return `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Project Status</title>
    <style>
      :root { --status-bar-color: var(--background-color-default, #ffffff); }
      * { box-sizing: border-box; }
      body {
        margin: 0;
        background: var(--background-color-default, #ffffff);
        color: var(--text-color-default, #1f2328);
        font-family: var(--font-sans, system-ui, sans-serif);
        font-size: var(--text-body-medium, 14px);
      }
      main { max-width: 860px; margin: 0 auto; padding: 32px 24px 48px; }
      h1 { margin: 0 0 20px; font-size: var(--text-title-large, 26px); }
      .grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; margin-bottom: 20px; }
      .card, .files {
        border: 1px solid var(--border-color-default, #d0d7de);
        border-radius: 10px;
        background: var(--background-color-subtle, #f6f8fa);
      }
      .card { padding: 16px; }
      .label { color: var(--text-color-muted, #656d76); font-size: 12px; text-transform: uppercase; letter-spacing: .06em; }
      .value { display: block; margin-top: 8px; font-size: 18px; font-weight: 600; overflow-wrap: anywhere; }
      .files { overflow: hidden; }
      .files-header { display: flex; justify-content: space-between; align-items: center; padding: 14px 16px; border-bottom: 1px solid var(--border-color-default, #d0d7de); }
      button {
        border: 1px solid var(--border-color-default, #d0d7de);
        border-radius: 6px;
        background: var(--background-color-default, #ffffff);
        color: var(--text-color-default, #1f2328);
        padding: 7px 12px;
        cursor: pointer;
      }
      button:hover { background: var(--background-color-subtle, #f6f8fa); }
      table { width: 100%; border-collapse: collapse; }
      td { padding: 10px 16px; border-bottom: 1px solid var(--border-color-muted, #d8dee4); }
      tr:last-child td { border-bottom: 0; }
      td:first-child { width: 70px; }
      code { font-family: var(--font-mono, monospace); }
      .clean { color: var(--text-color-muted, #656d76); text-align: center; }
      .error { color: var(--true-color-red, #cf222e); margin: 12px 16px; }
      @media (max-width: 600px) { .grid { grid-template-columns: 1fr; } }
    </style>
  </head>
  <body>
    <main>
      <h1>Project Status</h1>
      <div class="grid">
        <section class="card">
          <span class="label">Branch</span>
          <strong class="value">${escapeHtml(status.branch)}</strong>
        </section>
        <section class="card">
          <span class="label">Working tree</span>
          <strong class="value">${status.dirty ? "Changes present" : "Clean"}</strong>
        </section>
      </div>
      <section class="files">
        <div class="files-header">
          <strong>Changed files</strong>
          <button id="refresh" type="button">Refresh</button>
        </div>
        ${status.error ? `<p class="error">${escapeHtml(status.error)}</p>` : ""}
        <table><tbody>${fileRows}</tbody></table>
      </section>
    </main>
    <script>
      document.getElementById("refresh").addEventListener("click", async () => {
        const response = await fetch("/api/refresh", { method: "POST" });
        if (response.ok) location.reload();
      });
    </script>
  </body>
</html>`;
}

function escapeHtml(value) {
    return String(value)
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;")
        .replaceAll('"', "&quot;")
        .replaceAll("'", "&#039;");
}

async function startServer(instanceId) {
    const entry = servers.get(instanceId);
    if (entry) return entry;

    let workingDirectory;
    let status = { branch: "Unknown", dirty: false, files: [] };
    const server = createServer(async (req, res) => {
        if (req.url === "/api/refresh" && req.method === "POST") {
            status = await getGitStatus(workingDirectory);
            res.setHeader("Content-Type", "application/json");
            res.end(JSON.stringify(status));
            return;
        }
        res.setHeader("Content-Type", "text/html; charset=utf-8");
        res.end(renderHtml(instanceId, status));
    });
    // Port 0 = let the OS pick a free ephemeral port. Bind to loopback only.
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    const result = {
        server,
        url: `http://127.0.0.1:${port}/`,
        setWorkingDirectory(value) {
            workingDirectory = value;
        },
        setStatus(value) {
            status = value;
        },
    };
    servers.set(instanceId, result);
    return result;
}

// One handler per action declared in extension.json, keyed by action name.
// Use `ctx.session` and `ctx.workingDirectory` inside canvas callbacks (open,
// action handlers, and onClose) rather than capturing a module-level variable
// from joinSession(), so callbacks stay safe during retained-canvas
// rehydration and reconnects.
const actionHandlers = {
    refresh_status: async (ctx) => {
        return getGitStatus(ctx.workingDirectory);
    },
};

const [declaration] = manifest.canvases;

await joinSession({
    canvases: { definitions: [
        createCanvas({
            ...declaration,
            actions: declaration.actions?.map((action) => {
                const handler = Object.hasOwn(actionHandlers, action.name)
                    ? actionHandlers[action.name]
                    : undefined;
                if (typeof handler !== "function") {
                    throw new Error(`No handler for action "${action.name}" declared in extension.json`);
                }
                return { ...action, handler };
            }),
            // Called when the agent or host opens the canvas. We boot a local
            // HTTP server on an ephemeral port and hand its URL back to the
            // host so it can render the canvas. Re-opens with the same
            // instanceId reuse the existing server. Use `ctx.session` to
            // interact with the session (for example `ctx.session.on(...)`).
            open: async (ctx) => {
                let entry = servers.get(ctx.instanceId);
                if (!entry) {
                    entry = await startServer(ctx.instanceId);
                }
                entry.setWorkingDirectory(ctx.workingDirectory);
                entry.setStatus(await getGitStatus(ctx.workingDirectory));
                return {
                    title: declaration.displayName,
                    url: entry.url,
                };
            },
            // Tear the per-instance server down when the canvas is closed so
            // ports are not leaked across the lifetime of the extension.
            onClose: async (ctx) => {
                const entry = servers.get(ctx.instanceId);
                if (entry) {
                    servers.delete(ctx.instanceId);
                    await new Promise((resolve) => entry.server.close(() => resolve()));
                }
            },
        }),
    ] },
});
