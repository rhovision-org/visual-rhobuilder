// Money on the drawing, judged by what rholo's own accounts hold afterwards.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { notesOfApp, problemsOfApp, rholangOfApp } from "../src/app-contract.js";
import { startApp } from "../src/app-run.js";
import * as model from "../src/design-model.js";
import { costsOf } from "../src/money.js";
import { createRun, mapOf, runAll } from "../src/process.js";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url));
const registry = JSON.parse(read("data/primitives.json"));
const interpreter = read("runner/pkg/runner_bg.wasm");
const sale = () => model.normalize(JSON.parse(read("data/sale.json")));
const start = (design) => {
  assert.deepEqual(problemsOfApp(design, registry), []);
  return startApp(design, registry, interpreter);
};
const as = (actor, n = 1) => ({ person: `${actor} ${n}`, role: actor });
const ends = async (app) => Object.entries(await app.money()).filter(([, left]) => left !== 1000);
const moves = (item) => item.log.filter((step) => step.length > 3).map(([id, , word, amount]) => `${id} ${word} ${amount}`);
const edge = (design, id) => design.graph.edges.find((item) => item.id === id);
const box = (design, id) => design.graph.vertices.find((item) => item.id === id);
const problems = (change) => {
  const design = sale();
  change(design);
  return problemsOfApp(design, registry).map(({ text }) => text).join("\n");
};

test("the money waits in the app, and goes to the seller when the thing has arrived", async () => {
  const app = await start(sale());
  assert.equal((await app.start({ ...as("buyer"), inputs: { item: "bike", price: 300 } })).ok, true);
  assert.deepEqual(await ends(app), [["buyer 1", 700]], "the app holds it, not the seller");
  assert.deepEqual((await app.cases())[0].held, { hold: ["buyer 1", 300] });
  await app.act({ ...as("seller", 2), number: 1, inputs: { agreed: true } });
  assert.deepEqual(await ends(app), [["buyer 1", 700]]);
  await app.act({ ...as("courier"), number: 1, inputs: { arrived: true } });
  assert.deepEqual(await ends(app), [["buyer 1", 700], ["seller 2", 1300]], "the seller of this case, not the other one");
  const [item] = await app.cases();
  assert.deepEqual([item.held, item.off, moves(item)], [{}, false, ["hold holds 300", "pay pays 300"]]);
  assert.equal((await app.look("sales")).sales, 1);
});

test("a no, a lost parcel and a silent seller all give the money back", async () => {
  const app = await start(sale());
  const buy = () => app.start({ ...as("buyer"), inputs: { item: "bike", price: 300 } });
  await buy();
  await app.act({ ...as("seller"), number: 1, inputs: { agreed: false } });
  assert.deepEqual(await ends(app), []);
  await buy();
  await app.act({ ...as("seller"), number: 2, inputs: { agreed: true } });
  await app.act({ ...as("courier"), number: 2, inputs: { arrived: false } });
  assert.deepEqual(await ends(app), []);
  await buy();
  app.wait(10);
  assert.equal((await app.late({ person: "courier 2", role: "seller", number: 3 })).ok, true);
  assert.deepEqual(await ends(app), [], "whoever points it out gets nothing and pays nothing");
  for (const item of await app.cases()) assert.deepEqual([item.held, item.off, moves(item)], [{}, true, ["hold holds 300", "hold gives back 300"]]);
});

test("nobody can pay more than they have, and each case has its own money", async () => {
  const app = await start(sale());
  await app.start({ ...as("buyer"), inputs: { item: "house", price: 1001 } });
  assert.deepEqual(await ends(app), []);
  let [item] = await app.cases();
  assert.deepEqual([item.off, item.log.at(-1)], [true, ["hold", false, "there is not enough money"]]);
  await app.start({ ...as("buyer"), inputs: { item: "bike", price: 300 } });
  await app.start({ ...as("buyer", 2), inputs: { item: "car", price: 900 } });
  await app.act({ ...as("seller"), number: 2, inputs: { agreed: true } });
  await app.act({ ...as("seller"), number: 3, inputs: { agreed: false } });
  assert.deepEqual(await ends(app), [["buyer 1", 700]]);
  [, item] = await app.cases();
  assert.deepEqual(item.held, { hold: ["buyer 1", 300] });
});

test("going back gives the first payment back before taking the next", async () => {
  const design = sale();
  Object.assign(edge(design, "not-agreed"), { to: "buyer", kind: "again" });
  const app = await start(design);
  await app.start({ ...as("buyer"), inputs: { item: "bike", price: 600 } });
  await app.act({ ...as("seller"), number: 1, inputs: { agreed: false } });
  await app.act({ ...as("buyer"), number: 1, inputs: { item: "bike", price: 700 } });
  assert.deepEqual(await ends(app), [["buyer 1", 300]], "600 came back first, or 700 would have been too much");
  await app.act({ ...as("seller"), number: 1, inputs: { agreed: false } });
  await app.act({ ...as("buyer"), number: 1, inputs: { item: "bike", price: 2000 } });
  assert.deepEqual(await ends(app), [], "too much the next time: everything is back");
  assert.deepEqual([(await app.cases())[0].off, (await app.cases())[0].held], [true, {}]);
});

test("several people can pay in, and one gets it all or everybody gets it back", async () => {
  const design = model.emptyDesign();
  for (const id of ["ann", "bob", "cook"]) design.actors.push({ id, capabilities: [], begins: id !== "cook" });
  const ask = (name, type) => [{ name, type }];
  design.graph.vertices.push({ id: "a", kind: "hold", amount: { ask: "gift" } }, { id: "b", kind: "hold", amount: { fixed: 50 } },
    { id: "all", kind: "join" }, { id: "good", kind: "decide" }, { id: "out", kind: "pay", to: "cook" }, { id: "off", kind: "stop" });
  design.graph.edges = [["ann", "a", { asks: ask("gift", "number") }], ["bob", "b"], ["a", "all"], ["b", "all"], ["all", "cook"],
    ["cook", "good", { asks: ask("done", "yesno") }], ["good", "out", { when: { ask: "done", is: "is", value: true } }], ["good", "off"]]
    .map(([from, to, more]) => ({ id: `${from}>${to}`, from, to, verb: "goes on", kind: "call", ...more }));
  const app = await start(model.normalize(design));
  for (const [number, done, after] of [[1, false, []], [2, true, [["ann 1", 880], ["bob 1", 950], ["cook 1", 1170]]]]) {
    assert.equal((await app.start({ ...as("ann"), inputs: { gift: 120 } })).number, number);
    await app.act({ ...as("bob"), number });
    await app.act({ ...as("cook"), number, inputs: { done } });
    assert.deepEqual(await ends(app), after);
  }
});

test("a drawing that could lose money, or charge the wrong person, does not run", () => {
  assert.match(problems((d) => { delete box(d, "hold").amount; }), /how much money “Hold the money”/);
  assert.match(problems((d) => { box(d, "hold").amount = { ask: "item" }; }), /needs the number “item”/);
  assert.match(problems((d) => { box(d, "hold").amount = { fixed: -1 }; }), /how much/);
  assert.match(problems((d) => { box(d, "pay").to = "nobody"; }), /who gets the money/);
  assert.match(problems((d) => { edge(d, "lost").to = "sales"; }), /stay in the app for ever/);
  assert.match(problems((d) => { box(d, "hold").kind = "effect"; }), /nothing to pay out/);
  assert.match(problems((d) => { Object.assign(edge(d, "seller-late"), { to: "hold" }); }), /not clear who pays/, "whoever says that it is too late must not pay");
  assert.match(problems((d) => { d.graph.edges.push({ id: "x", from: "courier", to: "hold", verb: "x", kind: "again" }); }), /not clear who pays/);
  assert.match(problems((d) => { d.actors.push({ id: "friend", capabilities: [] }); box(d, "pay").to = "friend"; }), /does not know whom to pay/);
});

test("the page can say who pays what, and who can keep money waiting", () => {
  const design = sale();
  assert.deepEqual(costsOf(mapOf(design, registry), "buyer"), [{ box: "hold", ask: "price" }]);
  assert.deepEqual(costsOf(mapOf(design, registry), "seller"), []);
  assert.deepEqual(notesOfApp(design, registry), []);
  design.graph.edges = design.graph.edges.filter(({ id }) => id !== "courier-late");
  assert.match(notesOfApp(design, registry).join(), /as long as Courier does not answer/);
});

test("a drawing without money has nothing to do with accounts, and the model still runs one with money", () => {
  const plain = model.normalize(JSON.parse(read("data/purchase.json")));
  assert.doesNotMatch(rholangOfApp(plain, registry), /revVault|payOut|held"/);
  assert.match(rholangOfApp(sale(), registry), /rho:rchain:revVault/);
  assert.equal(runAll(createRun(sale(), { registry })).done, true);
});
