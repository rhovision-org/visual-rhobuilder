#!/usr/bin/env node
// Exercise the built pages in a real browser through the DevTools protocol.
// No browser package: it drives whichever Chromium is installed.

import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const DIST = join(ROOT, "dist");
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".wasm": "application/wasm", ".png": "image/png" };

function browserPath() {
  const candidates = [process.env.CHROME, "chromium", "chromium-browser", "google-chrome", "/snap/bin/chromium"].filter(Boolean);
  return candidates.find((candidate) => candidate.startsWith("/") ? existsSync(candidate) : true);
}

function serve() {
  return new Promise((resolveServe) => {
    const server = createServer((request, response) => {
      const name = new URL(request.url, "http://localhost").pathname;
      const file = join(DIST, name === "/" ? "index.html" : name);
      if (!file.startsWith(DIST)) { response.writeHead(403).end(); return; }
      try {
        response.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream" });
        response.end(readFileSync(file));
      } catch { response.writeHead(404).end(); }
    });
    server.listen(0, "127.0.0.1", () => resolveServe(server));
  });
}

class Tab {
  constructor(socket) {
    this.socket = socket;
    this.next = 1;
    this.waiting = new Map();
    socket.addEventListener("message", (event) => {
      const message = JSON.parse(event.data);
      const pending = this.waiting.get(message.id);
      if (!pending) return;
      this.waiting.delete(message.id);
      if (message.error) pending.reject(new Error(message.error.message));
      else pending.resolve(message.result);
    });
  }
  send(method, params = {}) {
    const id = this.next++;
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }
  async evaluate(expression) {
    const result = await this.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    return result.result.value;
  }
  async waitFor(expression, timeout = 15000) {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      if (await this.evaluate(expression)) return;
      await new Promise((done) => setTimeout(done, 100));
    }
    throw new Error(`timed out waiting for: ${expression}`);
  }
}

async function connect(url) {
  const list = await (await fetch(`${url}/json/list`)).json();
  const page = list.find((target) => target.type === "page");
  const socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((done, fail) => { socket.addEventListener("open", done); socket.addEventListener("error", fail); });
  const tab = new Tab(socket);
  await tab.send("Page.enable");
  await tab.send("Runtime.enable");
  return tab;
}

async function launch(chrome) {
  const profile = mkdtempSync(join(tmpdir(), "vrb-probe-"));
  const port = 9400 + Math.floor(Math.random() * 400);
  const child = spawn(chrome, ["--headless=new", "--no-sandbox", "--disable-gpu", `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, "about:blank"], { stdio: "ignore" });
  const url = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i++) {
    try { await fetch(`${url}/json/version`); return { child, url, profile }; } catch { await new Promise((done) => setTimeout(done, 100)); }
  }
  child.kill();
  throw new Error("Chromium did not open its debugging port");
}

const scenarios = [
  ["the run bar carries the model-trace boundary", async (tab) => tab.evaluate(`(() => {
    const label = document.querySelector(".run-boundary");
    return Boolean(label && label.textContent.includes("Model trace only") && label.getClientRects().length);
  })()`)],
  ["a copied link keeps the level of detail", async (tab) => {
    await tab.evaluate(`(() => {
      window.__copied = null;
      Object.defineProperty(navigator, "clipboard", { value: { writeText: async (text) => { window.__copied = text; } }, configurable: true });
      document.getElementById("share").click();
    })()`);
    await tab.waitFor("Boolean(window.__copied)");
    return tab.evaluate(`window.__copied.includes("?level=advanced#design=")`);
  }],
  ["a repaint keeps the active value and selection", async (tab) => tab.evaluate(`(async () => {
    const { redraw } = await import("/src/redraw.js");
    const box = document.createElement("div");
    box.innerHTML = '<input id="probe-field" value="start">';
    document.body.append(box);
    const first = box.querySelector("input");
    first.focus();
    first.value = "typed";
    first.setSelectionRange(2, 4);
    redraw(box, [Object.assign(document.createElement("input"), { id: "probe-field", value: "from-state" })]);
    const second = box.querySelector("input");
    const kept = second.value === "typed" && second.selectionStart === 2 && second.selectionEnd === 4 && document.activeElement === second;
    box.remove();
    return kept;
  })()`)],
  ["a repaint waits for input-method composition", async (tab) => tab.evaluate(`(async () => {
    const { redraw } = await import("/src/redraw.js");
    const box = document.createElement("div");
    box.innerHTML = '<input id="probe-compose" value="">';
    document.body.append(box);
    const first = box.querySelector("input");
    first.focus();
    redraw(box, [first]);
    first.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    redraw(box, [Object.assign(document.createElement("input"), { id: "probe-compose", value: "" })]);
    const waited = box.contains(first);
    first.value = "にほん";
    first.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
    await new Promise((done) => setTimeout(done, 50));
    const second = box.querySelector("input");
    const kept = second !== first && second.value === "にほん";
    box.remove();
    return waited && kept;
  })()`)],
  ["a box offers a keyboard connection and cancels it", async (tab) => tab.evaluate(`(() => {
    const boxes = () => [...document.querySelectorAll("#board [data-key]")];
    if (boxes().length < 2) return { ok: false, detail: "fewer than two boxes" };
    boxes()[0].focus();
    boxes()[0].dispatchEvent(new KeyboardEvent("keydown", { key: "c", bubbles: true }));
    const hints = () => [...document.querySelectorAll(".board-hint")].map((hint) => hint.textContent);
    const started = hints().some((text) => text.includes("Tab to another box"));
    boxes()[0].focus();
    boxes()[0].dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    const stopped = !hints().some((text) => text.includes("Tab to another box"));
    return { ok: started && stopped, detail: { started, stopped, hints: hints(), level: document.documentElement.dataset.level } };
  })()`)],
];

async function main() {
  const chrome = browserPath();
  if (!chrome) {
    console.log("rendering probe: no Chromium found; skipped");
    return;
  }
  const server = await serve();
  const { child, url, profile } = await launch(chrome);
  let failed = 0;
  try {
    const tab = await connect(url);
    await tab.send("Page.navigate", { url: `http://127.0.0.1:${server.address().port}/index.html?level=advanced` });
    await tab.waitFor(`document.readyState === "complete" && Boolean(document.querySelector("#board [data-key]"))`, 30000);
    for (const [name, run] of scenarios) {
      let outcome = false;
      try { outcome = await run(tab); } catch (error) { console.log(`  ERROR ${name}: ${error.message}`); }
      const ok = typeof outcome === "boolean" ? outcome : outcome?.ok;
      if (ok) console.log(`  pass  ${name}`);
      else {
        failed += 1;
        const detail = outcome?.detail ? `  (${JSON.stringify(outcome.detail)})` : "";
        console.log(`  FAIL  ${name}${detail}`);
      }
    }
  } finally {
    child.kill();
    server.close();
    rmSync(profile, { recursive: true, force: true });
  }
  process.exitCode = failed ? 1 : 0;
}

main().catch((error) => { console.error(`rendering probe: ${error.message}`); process.exitCode = 1; });
