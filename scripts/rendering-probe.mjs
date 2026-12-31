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
        const body = readFileSync(file);
        response.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream" });
        response.end(body);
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
      try { if (await this.evaluate(expression)) return; } catch { /* a navigation replaced the context */ }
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
  let stderr = "";
  const child = spawn(chrome, ["--headless=new", "--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  const active = join(profile, "DevToolsActivePort");
  // A busy hosted runner has taken 16 s to start Chrome at all, so allow a minute.
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    let port = "";
    try { port = readFileSync(active, "utf8").split("\n")[0].trim(); } catch { /* not written yet */ }
    port ||= stderr.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)/)?.[1] ?? "";
    if (port) {
      const url = `http://127.0.0.1:${port}`;
      try { await fetch(`${url}/json/version`); return { child, url, profile }; } catch { /* not ready */ }
    }
    await new Promise((done) => setTimeout(done, 100));
  }
  child.kill("SIGKILL");
  throw new Error(`Chromium did not open its debugging port${stderr ? `: ${stderr.slice(0, 500)}` : ""}`);
}

let origin = "";
const scenarios = [
  ["run states carry the model-trace boundary where they are shown", async (tab) => tab.evaluate(`(() => {
    const shown = (el) => Boolean(el && el.textContent.includes("Model trace only") && el.getClientRects().length);
    return shown(document.querySelector(".run-boundary")) && shown(document.querySelector("#tab-panel .honesty"));
  })()`)],
  ["a copied link restores the design and level", async (tab) => {
    const before = await tab.evaluate(`({
      nodes: document.querySelectorAll("#board [data-key]").length,
      edges: document.querySelectorAll("#board [data-edge]").length,
    })`);
    await tab.evaluate(`(() => {
      window.__copied = null;
      Object.defineProperty(navigator, "clipboard", { value: { writeText: async (text) => { window.__copied = text; } }, configurable: true });
      document.getElementById("tab-check").click();
      document.getElementById("share").click();
    })()`);
    await tab.waitFor("Boolean(window.__copied)");
    const link = await tab.evaluate("window.__copied");
    await tab.send("Page.navigate", { url: link });
    await tab.waitFor(`document.readyState === "complete" && document.querySelectorAll("#board [data-key]").length === ${before.nodes}`, 30000);
    const after = await tab.evaluate(`({
      nodes: document.querySelectorAll("#board [data-key]").length,
      edges: document.querySelectorAll("#board [data-edge]").length,
      level: document.documentElement.dataset.level,
      tab: document.getElementById("tab-check").getAttribute("aria-selected"),
    })`);
    await tab.evaluate('document.getElementById("tab-run").click()');
    return { ok: link.includes("level=advanced") && link.includes("tab=check") && after.nodes === before.nodes && after.edges === before.edges && after.level === "advanced" && after.tab === "true", detail: { before, after } };
  }],
  ["a damaged link reports failure beside the story", async (tab) => {
    await tab.send("Page.navigate", { url: `${origin}/index.html?level=advanced#design=AAAA` });
    await tab.waitFor(`document.readyState === "complete" && document.getElementById("story")?.textContent.includes("could not be opened")`, 30000);
    const shown = await tab.evaluate(`Boolean(document.getElementById("story")?.getClientRects().length)`);
    await tab.send("Page.navigate", { url: `${origin}/index.html?level=advanced` });
    await tab.waitFor(`document.readyState === "complete" && Boolean(document.querySelector("#board [data-key]"))`, 30000);
    return shown;
  }],
  ["a refused file leaves the drawing alone and explains why", async (tab) => {
    const before = await tab.evaluate(`document.getElementById("story").textContent + "|" + document.querySelectorAll("#board [data-key]").length`);
    await tab.evaluate(`(() => {
      const transfer = new DataTransfer();
      transfer.items.add(new File(['{"schema":"not-a-design"}'], "bad.json", { type: "application/json" }));
      const input = document.getElementById("file");
      input.files = transfer.files;
      input.dispatchEvent(new Event("change", { bubbles: true }));
    })()`);
    await tab.waitFor(`!document.getElementById("toast").hidden && document.getElementById("toast").textContent.length > 0`, 10000);
    const outcome = await tab.evaluate(`({
      story: document.getElementById("story").textContent + "|" + document.querySelectorAll("#board [data-key]").length,
      toast: document.getElementById("toast").textContent,
    })`);
    return { ok: outcome.story === before && outcome.toast.length > 0, detail: { before, outcome } };
  }],
  ["a refused connection leaves the drawing alone and explains why", async (tab) => {
    await tab.evaluate(`(() => {
      const select = document.getElementById("example");
      select.value = "faulty";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    })()`);
    await tab.waitFor(`document.querySelectorAll("#board [data-edge]").length > 0`);
    const outcome = await tab.evaluate(`(() => {
      const connect = () => {
        document.querySelector('#board [data-key="actor:guestA"]').focus();
        document.querySelector('#board [data-key="actor:guestA"]').dispatchEvent(new KeyboardEvent("keydown", { key: "c", bubbles: true }));
        const to = document.querySelector('#board [data-key="vertex:checkA"]');
        to.focus();
        to.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      };
      connect();
      const before = document.querySelectorAll("#board [data-edge]").length;
      connect();
      const after = document.querySelectorAll("#board [data-edge]").length;
      const toast = document.getElementById("toast");
      return { ok: before === after && !toast.hidden && toast.textContent.includes("already connected"), detail: { before, after, toast: toast.textContent } };
    })()`);
    await tab.send("Page.navigate", { url: `${origin}/index.html?level=advanced` });
    await tab.waitFor(`document.readyState === "complete" && Boolean(document.querySelector("#board [data-key]"))`, 30000);
    return outcome;
  }],
  ["opening a link shows a waiting state where the result appears", async (tab) => {
    await tab.evaluate(`(() => {
      window.__copied = null;
      Object.defineProperty(navigator, "clipboard", { value: { writeText: async (text) => { window.__copied = text; } }, configurable: true });
      document.getElementById("share").click();
    })()`);
    await tab.waitFor("Boolean(window.__copied)");
    const link = await tab.evaluate("window.__copied");
    const waiting = await tab.evaluate(`(async () => {
      const hash = ${JSON.stringify(new URL(link).hash)};
      const seen = await new Promise((resolve) => {
        window.addEventListener("hashchange", () => resolve(document.getElementById("story").textContent), { once: true });
        location.hash = hash;
      });
      return seen.includes("Opening the design in this link");
    })()`);
    await tab.waitFor(`!document.getElementById("story").textContent.includes("Opening the design in this link")`, 10000);
    return waiting;
  }],
  ["a late link cannot replace a newer selection", async (tab) => {
    await tab.evaluate(`(() => {
      const select = document.getElementById("example");
      select.value = "faulty";
      select.dispatchEvent(new Event("change", { bubbles: true }));
      window.__copied = null;
      Object.defineProperty(navigator, "clipboard", { value: { writeText: async (text) => { window.__copied = text; } }, configurable: true });
      document.getElementById("share").click();
    })()`);
    await tab.waitFor("Boolean(window.__copied)");
    const link = await tab.evaluate("window.__copied");
    const outcome = await tab.evaluate(`(async () => {
      const select = document.getElementById("example");
      select.value = "safe";
      select.dispatchEvent(new Event("change", { bubbles: true }));
      const keys = () => [...document.querySelectorAll("#board [data-key]")].map((node) => node.dataset.key).join(",");
      const before = keys();
      const Original = window.DecompressionStream;
      window.DecompressionStream = class {
        constructor(format) {
          const inner = new Original(format);
          this.writable = inner.writable;
          this.readable = inner.readable.pipeThrough(new TransformStream({
            transform(chunk, controller) { setTimeout(() => controller.enqueue(chunk), 120); },
          }));
        }
      };
      location.hash = ${JSON.stringify(new URL(link).hash)};
      await new Promise((done) => setTimeout(done, 30));
      const node = document.querySelector("#board [data-key]");
      node.focus();
      node.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      await new Promise((done) => setTimeout(done, 500));
      window.DecompressionStream = Original;
      return { ok: keys() === before && !document.getElementById("story").textContent.includes("Opening the design"), detail: { before, after: keys() } };
    })()`);
    return outcome;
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
  ["an unrelated repaint keeps the inspector field in use", async (tab) => tab.evaluate(`(async () => {
    const boxes = [...document.querySelectorAll("#board [data-key]")];
    boxes[0].focus();
    boxes[0].dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    document.querySelector("#board [data-key]").focus();
    document.querySelector("#board [data-key]").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    const field = () => [...document.querySelectorAll("#inspector input[type=text], #inspector textarea")][0];
    const first = field();
    if (!first) return { ok: false, detail: "no inspector text field" };
    const id = first.id;
    first.focus();
    first.value = "typed";
    first.setSelectionRange(1, 3);
    document.getElementById("undo").click();
    const second = field();
    const caret = document.activeElement === second && second.value === "typed" && second.selectionStart === 1 && second.selectionEnd === 3;
    second.focus();
    second.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    document.getElementById("redo").click();
    const waited = document.getElementById(id).isConnected && document.getElementById(id) === second;
    second.value = "にほん";
    second.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
    await new Promise((done) => setTimeout(done, 50));
    const third = field();
    return { ok: caret && waited && third.value === "にほん", detail: { caret, waited, value: third.value } };
  })()`)],
  ["changing level changes no rendered fact", async (tab) => tab.evaluate(`(() => {
    const facts = () => ({
      nodes: [...document.querySelectorAll("#board [data-key]")].map((node) => node.dataset.key),
      edges: [...document.querySelectorAll("#board [data-edge]")].map((edge) => edge.dataset.edge),
      story: document.getElementById("story").textContent,
      selected: [...document.querySelectorAll("#board .box.selected")].map((node) => node.dataset.key),
    });
    const before = JSON.stringify(facts());
    const button = (label) => [...document.querySelectorAll("#level-switch button")].find((item) => item.textContent === label);
    button("Simple").click();
    const simple = JSON.stringify(facts());
    button("Advanced").click();
    const after = JSON.stringify(facts());
    return { ok: before === simple && before === after && document.documentElement.dataset.level === "advanced", detail: { before, simple, after } };
  })()`)],
  ["the drawing is reachable at phone width", async (tab) => {
    await tab.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    const result = await tab.evaluate(`(() => {
      const nodes = [...document.querySelectorAll("#board [data-key]")];
      const hidden = [];
      for (const node of nodes) {
        node.scrollIntoView({ block: "center", inline: "center" });
        const box = node.getBoundingClientRect();
        if (box.width === 0 || box.right <= 0 || box.left >= innerWidth) hidden.push(node.dataset.key);
      }
      return { ok: nodes.length > 0 && hidden.length === 0, detail: { nodes: nodes.length, hidden } };
    })()`);
    await tab.send("Emulation.clearDeviceMetricsOverride");
    return result;
  }],
  ["reloading the same design gives the same drawing", async (tab) => {
    const drawing = () => tab.evaluate(`JSON.stringify([...document.querySelectorAll("#board [data-key]")].map((node) => {
      const shape = node.querySelector("rect, polygon");
      return [node.dataset.key, shape.getAttribute("x"), shape.getAttribute("y"), shape.getAttribute("points")];
    }))`);
    const before = await drawing();
    await tab.send("Page.reload");
    await tab.waitFor(`document.readyState === "complete" && Boolean(document.querySelector("#board [data-key]"))`, 30000);
    const after = await drawing();
    return { ok: before === after, detail: { before, after } };
  }],
  ["arrow keys move the focused box", async (tab) => tab.evaluate(`(() => {
    const boxes = [...document.querySelectorAll("#board [data-key]")];
    const first = boxes[0];
    first.focus();
    const key = first.dataset.key;
    const at = () => document.querySelector('#board [data-key="' + CSS.escape(key) + '"]');
    const x = () => at().querySelector("rect, polygon").getAttribute("x");
    const before = x();
    at().dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    const after = x();
    return { ok: Number(after) > Number(before) && document.activeElement === at(), detail: { before, after, keys: Object.keys(localStorage), draft: localStorage.getItem("vrb-design")?.slice(0, 300) } };
  })()`)],
  ["reduced motion removes the moving dot", async (tab) => {
    await tab.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
    const quiet = await tab.evaluate(`(async () => {
      document.getElementById("play").click();
      await new Promise((done) => setTimeout(done, 150));
      const moving = document.querySelectorAll(".chip.moving").length;
      document.getElementById("play").click();
      return moving === 0;
    })()`);
    await tab.send("Emulation.setEmulatedMedia", { features: [] });
    return quiet;
  }],
  ["an empty design says how to start", async (tab) => {
    const shown = await tab.evaluate(`(() => {
      document.getElementById("new").click();
      return [...document.querySelectorAll(".board-hint")].some((hint) => hint.textContent.includes("Add a person"));
    })()`);
    await tab.evaluate('localStorage.removeItem("vrb-design")');
    await tab.send("Page.navigate", { url: `${origin}/index.html?level=advanced` });
    await tab.waitFor(`document.readyState === "complete" && Boolean(document.querySelector("#board [data-key]"))`, 30000);
    return shown;
  }],
  ["a connection with a missing endpoint is reported", async (tab) => {
    const design = JSON.parse(readFileSync(join(DIST, "data/faulty-booking.json"), "utf8"));
    design.graph.edges.push({ id: "probe-missing", from: "nobody", to: design.actors[0].id, verb: "asks", kind: "causal" });
    await tab.evaluate(`localStorage.setItem("vrb-design", ${JSON.stringify(JSON.stringify(design))})`);
    await tab.send("Page.navigate", { url: `${origin}/index.html?level=advanced` });
    await tab.waitFor(`document.readyState === "complete" && document.getElementById("board")`, 30000);
    const outcome = await tab.evaluate(`({
      warning: [...document.querySelectorAll(".board-hint")].some((hint) => hint.textContent.includes("cannot be drawn")),
      drawn: document.querySelectorAll("#board [data-edge]").length,
    })`);
    await tab.evaluate('localStorage.removeItem("vrb-design")');
    await tab.send("Page.navigate", { url: `${origin}/index.html?level=advanced` });
    await tab.waitFor(`document.readyState === "complete" && Boolean(document.querySelector("#board [data-key]"))`, 30000);
    return { ok: outcome.warning && outcome.drawn === design.graph.edges.length - 1, detail: { ...outcome, expected: design.graph.edges.length - 1 } };
  }],
  ["all pages give every visible control a name", async (tab) => {
    const missing = [];
    for (const page of ["index.html?level=advanced", "cooperation.html", "design.html"]) {
      await tab.send("Page.navigate", { url: `${origin}/${page}` });
      await tab.waitFor(`document.readyState === "complete" && document.body.getClientRects().length > 0`, 30000);
      const absent = await tab.evaluate(`(() => {
        const text = (el) => (el.innerText || el.textContent || "").trim();
        const name = (el) => {
          const label = el.getAttribute("aria-label")?.trim();
          if (label) return label;
          const ids = (el.getAttribute("aria-labelledby") ?? "").split(/\\s+/).filter(Boolean);
          if (ids.length) return ids.map((id) => text(document.getElementById(id) ?? document.body)).join(" ").trim();
          if (el.labels && [...el.labels].map(text).join(" ").trim()) return [...el.labels].map(text).join(" ").trim();
          if (text(el)) return text(el);
          return (el.getAttribute("title") || el.getAttribute("placeholder") || el.getAttribute("alt") || "").trim();
        };
        return [...document.querySelectorAll("button, input, select, textarea, a[href], [role=button], [role=tab]")]
          .filter((el) => el.getClientRects().length && !el.closest("[hidden]") && getComputedStyle(el).visibility !== "hidden")
          .filter((el) => !name(el))
          .map((el) => el.outerHTML.slice(0, 120));
      })()`);
      for (const item of absent) missing.push(`${page}: ${item}`);
    }
    await tab.send("Page.navigate", { url: `${origin}/index.html?level=advanced` });
    await tab.waitFor(`document.readyState === "complete" && Boolean(document.querySelector("#board [data-key]"))`, 30000);
    return { ok: missing.length === 0, detail: missing };
  }],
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
  origin = `http://127.0.0.1:${server.address().port}`;
  const { child, url, profile } = await launch(chrome);
  let failed = 0;
  try {
    const tab = await connect(url);
    await tab.send("Page.navigate", { url: `${origin}/index.html?level=advanced` });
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
    child.kill("SIGKILL");
    server.close();
    server.closeAllConnections?.();
    rmSync(profile, { recursive: true, force: true });
  }
  process.exit(failed ? 1 : 0);
}

main().catch((error) => { console.error(`rendering probe: ${error.message}`); process.exit(1); });
