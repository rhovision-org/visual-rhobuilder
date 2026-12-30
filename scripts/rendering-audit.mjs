#!/usr/bin/env node
// Audit the rendering specification against its own rules and the source tree.
//
// The registry is the only place verdicts live. This script refuses a pass that
// is not supported by a whole-clause check, a gap without evidence, a document
// that has drifted from the registry, or a baseline that hides a change.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SPEC = "spec/rendering/spec.json";
const BASELINE = "spec/rendering/baseline.json";
const DOC = "docs/rendering-spec.md";
const VERDICTS = new Set(["met", "partial", "violated", "unverified"]);
const SEVERITIES = new Set(["S0", "S1", "S2", "S3"]);

const count = (text, literal) => text.split(literal).length - 1;

export function audit({ spec, baseline, doc, read }) {
  const errors = [];
  const err = (message) => errors.push(message);
  const text = (file) => read(file);
  const clauseById = new Map();
  const checkById = new Map();
  const gapById = new Map();

  for (const clause of spec.clauses ?? []) {
    if (clauseById.has(clause.id)) err(`${clause.id}: duplicate clause`);
    clauseById.set(clause.id, clause);
    for (const field of ["id", "group", "title", "statement"]) {
      if (!clause[field]) err(`${clause.id}: missing ${field}`);
    }
    if (!clause.scope?.length) err(`${clause.id}: no page scope`);
  }

  for (const page of spec.pages ?? []) {
    if (!page.endsWith(".html") || text(page) === null) err(`scope: page ${page} not found`);
  }

  const checkResults = [];
  for (const check of spec.checks ?? []) {
    if (checkById.has(check.id)) err(`${check.id}: duplicate check`);
    checkById.set(check.id, check);
    if (!["whole-clause", "partial"].includes(check.coverage)) err(`${check.id}: bad coverage`);
    for (const clauseId of check.covers ?? []) {
      if (!clauseById.has(clauseId)) err(`${check.id}: unknown covered clause ${clauseId}`);
    }
    let passed = false;
    if (check.kind === "probe") {
      const probeText = text("scripts/rendering-probe.mjs") ?? "";
      const scenarios = check.scenarios ?? [];
      if (!scenarios.length) err(`${check.id}: probe check names no scenarios`);
      passed = scenarios.every((name) => probeText.includes(`["${name}"`));
      if (!passed) err(`${check.id}: probe scenario is not declared`);
    } else if (check.kind === "test") {
      const source = text(check.locator?.file ?? "");
      if (source === null) err(`${check.id}: test file not found: ${check.locator?.file}`);
      else if (!check.locator?.contains) err(`${check.id}: test check names no test`);
      else {
        passed = count(source, check.locator.contains) === 1;
        if (!passed) err(`${check.id}: test locator does not occur exactly once`);
      }
    } else {
      const source = text(check.locator?.file ?? "");
      if (source === null) {
        err(`${check.id}: check file not found: ${check.locator?.file}`);
      } else if ("present" in (check.locator ?? {})) {
        passed = source.includes(check.locator.present);
      } else if ("absent" in (check.locator ?? {})) {
        passed = !source.includes(check.locator.absent);
      } else {
        err(`${check.id}: check has no decidable locator`);
      }
    }
    checkResults.push({ ...check, passed });
    checkById.set(check.id, { ...check, passed });
  }

  const conformance = new Map();
  for (const record of spec.conformance ?? []) {
    if (!clauseById.has(record.clauseId)) err(`${record.clauseId}: conformance for unknown clause`);
    if (conformance.has(record.clauseId)) err(`${record.clauseId}: duplicate conformance record`);
    conformance.set(record.clauseId, record);
    if (!VERDICTS.has(record.verdict)) err(`${record.clauseId}: bad verdict ${record.verdict}`);
    for (const checkId of record.evidence ?? []) {
      const check = checkById.get(checkId);
      if (!check) err(`${record.clauseId}: unknown evidence ${checkId}`);
      else if (!check.covers?.includes(record.clauseId)) err(`${record.clauseId}: ${checkId} does not cover it`);
    }
  }
  for (const clauseId of clauseById.keys()) {
    if (!conformance.has(clauseId)) err(`${clauseId}: no conformance record`);
  }

  for (const gap of spec.gaps ?? []) {
    if (gapById.has(gap.id)) err(`${gap.id}: duplicate gap`);
    gapById.set(gap.id, gap);
    if (!SEVERITIES.has(gap.severity)) err(`${gap.id}: bad severity ${gap.severity}`);
    if (!gap.clauses?.length) err(`${gap.id}: no clause`);
    for (const clauseId of gap.clauses ?? []) {
      if (!clauseById.has(clauseId)) err(`${gap.id}: unknown clause ${clauseId}`);
    }
    const source = text(gap.locator?.file ?? "");
    if (source === null) err(`${gap.id}: evidence file not found: ${gap.locator?.file}`);
    else if (!gap.locator?.contains || count(source, gap.locator.contains) !== 1) {
      err(`${gap.id}: negative evidence must occur exactly once in ${gap.locator?.file}`);
    }
  }

  const metSupported = (clauseId) => checkResults.some((check) =>
    check.passed && check.coverage === "whole-clause" && check.covers?.includes(clauseId));
  for (const [clauseId, record] of conformance) {
    const hasGap = (spec.gaps ?? []).some((gap) => gap.clauses?.includes(clauseId));
    const evidencePasses = (record.evidence ?? []).every((id) => checkById.get(id)?.passed);
    if (record.verdict === "met") {
      if (!metSupported(clauseId)) err(`${clauseId}: met without a passing whole-clause check`);
      if (hasGap) err(`${clauseId}: met while a gap is open`);
      if (!evidencePasses) err(`${clauseId}: met with failing evidence`);
    }
    if (record.verdict === "violated" && !hasGap) err(`${clauseId}: violated without a gap record`);
  }

  const open = new Set((spec.gaps ?? []).map((gap) => gap.id));
  const recorded = new Set(baseline.open ?? []);
  for (const id of open) if (!recorded.has(id)) err(`${id}: open gap is not in the baseline`);
  for (const id of recorded) {
    if (!gapById.has(id)) err(`${id}: baseline names an unknown gap`);
    else if (!open.has(id)) err(`${id}: baseline still lists a closed gap; remove it`);
  }

  const headings = new Set([...doc.matchAll(/^### (R-\d{2})\b/gm)].map((match) => match[1]));
  for (const id of clauseById.keys()) if (!headings.has(id)) err(`${id}: missing from ${DOC}`);
  for (const id of headings) if (!clauseById.has(id)) err(`${id}: in ${DOC} but not in the registry`);

  return { errors, checkResults, conformance, gapById };
}

export function formatReport({ errors, checkResults, conformance, gapById }, spec) {
  const lines = ["Rendering specification audit", ""];
  for (const check of checkResults) {
    lines.push(`  ${check.passed ? "pass" : "FAIL"}  ${check.id}  ${check.title}`);
  }
  lines.push("", "Clause verdicts");
  for (const clause of spec.clauses) {
    const record = conformance.get(clause.id);
    const gaps = [...gapById.values()].filter((gap) => gap.clauses.includes(clause.id));
    const suffix = gaps.length ? `  [${gaps.map((gap) => `${gap.id}/${gap.severity}`).join(", ")}]` : "";
    lines.push(`  ${record.verdict.padEnd(10)} ${clause.id}  ${clause.title}${suffix}`);
  }
  lines.push("", `${spec.gaps.length} open gaps in the baseline.`);
  if (errors.length) {
    lines.push("", "Errors:");
    for (const message of errors) lines.push(`  - ${message}`);
  } else {
    lines.push("The registry, document, checks and baseline agree.");
  }
  return lines.join("\n");
}

function main() {
  const read = (relative) => {
    try { return readFileSync(join(ROOT, relative), "utf8"); } catch { return null; }
  };
  const spec = JSON.parse(read(SPEC));
  const baseline = JSON.parse(read(BASELINE));
  const doc = read(DOC) ?? "";
  const result = audit({ spec, baseline, doc, read });
  console.log(formatReport(result, spec));
  process.exitCode = result.errors.length ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
