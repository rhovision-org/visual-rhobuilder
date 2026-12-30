import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { audit } from "../scripts/rendering-audit.mjs";
import { normalize, SCHEMA } from "../src/design-model.js";

const read = (relative) => {
  try { return readFileSync(new URL(`../${relative}`, import.meta.url), "utf8"); } catch { return null; }
};
const load = () => ({
  spec: JSON.parse(read("spec/rendering/spec.json")),
  baseline: JSON.parse(read("spec/rendering/baseline.json")),
  doc: read("docs/rendering-spec.md"),
  read,
});
const errorsFor = (change) => {
  const input = load();
  change(input);
  return audit(input).errors;
};

test("the committed rendering specification agrees with its evidence", () => {
  assert.deepEqual(audit(load()).errors, []);
});

test("a clause cannot be met without a passing whole-clause check", () => {
  const errors = errorsFor(({ spec }) => {
    const record = spec.conformance.find((item) => item.clauseId === "R-04");
    record.verdict = "met";
  });
  assert.ok(errors.some((message) => /R-04: met without a passing whole-clause check/.test(message)));
});

const testGap = (overrides = {}) => ({
  id: "G-TEST", clauses: ["R-01"], severity: "S3", summary: "test", consequence: "test",
  locator: { file: "src/app.js", contains: "function setLevel(level) {" }, ...overrides,
});

test("an open gap must be in the baseline", () => {
  const errors = errorsFor(({ spec }) => spec.gaps.push(testGap()));
  assert.ok(errors.some((message) => /G-TEST: open gap is not in the baseline/.test(message)));
});

test("a fixed gap must leave the baseline", () => {
  const errors = errorsFor(({ baseline }) => baseline.open.push("G-99"));
  assert.ok(errors.some((message) => /G-99: baseline names an unknown gap/.test(message)));
});

test("a gap needs negative evidence at a real location", () => {
  const errors = errorsFor(({ spec, baseline }) => {
    spec.gaps.push(testGap({ locator: { file: "src/app.js", contains: "not in the source" } }));
    baseline.open.push("G-TEST");
  });
  assert.ok(errors.some((message) => /G-TEST: negative evidence must occur exactly once/.test(message)));
});

test("the document must name every clause and no others", () => {
  const errors = errorsFor((input) => {
    input.doc = input.doc.replace("### R-17", "### R-99");
  });
  assert.ok(errors.some((message) => /R-17: missing from/.test(message)));
  assert.ok(errors.some((message) => /R-99: in .* but not in the registry/.test(message)));
});

test("opening and saving a design keeps fields the page does not know", () => {
  const design = {
    schema: SCHEMA,
    app: { name: "Unknown fields", custom: { keep: [1, 2, 3] } },
    graph: { vertices: [], edges: [{ id: "e", from: "a", to: "b", future: "kept" }] },
    futureTopLevel: { kept: true },
  };
  const opened = normalize(design);
  const saved = JSON.parse(JSON.stringify(opened));
  assert.deepEqual(saved.app.custom, design.app.custom);
  assert.equal(saved.graph.edges[0].future, "kept");
  assert.deepEqual(saved.futureTopLevel, design.futureTopLevel);
});

test("every graph state has a cue other than colour", () => {
  const css = readFileSync(new URL("../styles.css", import.meta.url), "utf8");
  const rules = [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)].map((match) => ({
    selectors: match[1].split(",").map((item) => item.trim()),
    body: match[2],
  }));
  for (const selector of [".wire.used", ".wire.live", ".wire.wrong", ".wire.pending", ".box.live rect", ".box.trouble rect", ".box.broken rect", ".box.selected rect"]) {
    assert.ok(rules.some((rule) => rule.selectors.includes(selector) && /stroke-width|stroke-dasharray/.test(rule.body)),
      `${selector} has no cue other than colour`);
  }
});
