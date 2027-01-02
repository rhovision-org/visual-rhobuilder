// Money on the drawing: two steps, "hold" and "pay". No DOM, no network.
//
// A hold step takes money from whoever has just acted and keeps it in an account
// of the case itself. A pay step gives everything the case holds to one person.
// If the case is called off first, everybody gets back what they paid in. The
// accounts are rholo's own (`rho:rchain:revVault`); src/app-contract.js writes
// the Rholang.
//
//   { kind: "hold", amount: { ask: "price" } | { fixed: 5 } }
//   { kind: "pay", to: "seller" }

import { isRefusal, labelOf } from "./process.js";

const kindOf = (map, id) => map.nodes.get(id)?.item?.kind;
const isPerson = (map, id) => map.nodes.get(id)?.type === "actor";
export const holdsIn = (map) => [...map.nodes.keys()].filter((id) => kindOf(map, id) === "hold");
export const paysIn = (map) => [...map.nodes.keys()].filter((id) => kindOf(map, id) === "pay");
export const hasMoney = (map) => holdsIn(map).length + paysIn(map).length > 0;

// Everything that can lead to a box. Going back stops at people if `person` is set,
// and says whether the way there begins with somebody being too late.
function before(map, id, person) {
  const seen = new Set([id]);
  let late = false;
  for (const at of seen) {
    if (person && isPerson(map, at)) continue;
    for (const edge of map.into.get(at)) if (!map.news.has(edge.id)) seen.add(edge.from);
    for (const edge of [...map.late.values()].flat()) {
      if (edge.to !== at) continue;
      late = true;
      if (!person) seen.add(edge.from);
    }
  }
  seen.delete(id);
  return { ids: [...seen], late };
}

/** The one person who pays at a hold step: whoever acts right before it. Null if that is not clear. */
export function payerOf(map, id) {
  const { ids, late } = before(map, id, true);
  const people = ids.filter((at) => isPerson(map, at));
  return people.length === 1 && !late ? people[0] : null;
}

// Whether money held when a box is finished always comes out again. A circle is
// fine as long as there is a way out of it, which is looked at separately. Somebody
// who only hears the news does nothing with it, so nothing goes on from there.
function settles(map, id, seen = new Set()) {
  if (["pay", "stop"].includes(kindOf(map, id)) || seen.has(id)) return true;
  const on = new Set(seen).add(id);
  const go = (edge) => !map.news.has(edge.id) && settles(map, edge.to, on);
  const out = map.out.get(id);
  const plain = out.filter((edge) => !isRefusal(edge));
  const refused = out.filter(isRefusal);
  const ways = kindOf(map, id) === "decide" ? plain.length > 0 && plain.every(go) : plain.some(go);
  return ways && (!refused.length || refused.some(go)) && map.late.get(id).every(go);
}

function ends(map, from) {
  const seen = new Set([from]);
  for (const at of seen) for (const edge of [...map.out.get(at), ...map.late.get(at)]) if (!map.news.has(edge.id)) seen.add(edge.to);
  return [...seen].some((id) => ["pay", "stop"].includes(kindOf(map, id)));
}

/** What is still missing, as [box, text]. `types` are the questions people are asked, by name. */
export function moneyProblems(map, types) {
  const found = [];
  const name = (id) => `“${labelOf(map.nodes.get(id))}”`;
  for (const id of holdsIn(map)) {
    const { ask, fixed } = map.nodes.get(id).item.amount ?? {};
    if (ask !== undefined ? types.get(ask) !== "number" : !(Number.isSafeInteger(fixed) && fixed > 0)) {
      found.push([id, ask ? `${name(id)} needs the number “${ask}”, which nobody is asked.` : `Say how much money ${name(id)} takes.`]);
    }
    if (!payerOf(map, id)) found.push([id, `It is not clear who pays at ${name(id)}. Put it right after the one person who pays.`]);
    if (!settles(map, id) || !ends(map, id)) found.push([id, `Money could stay in the app for ever after ${name(id)}. Every way on needs a step that pays it out or calls it off.`]);
  }
  for (const id of paysIn(map)) {
    const { to } = map.nodes.get(id).item;
    const { ids } = before(map, id, false);
    if (!isPerson(map, to)) found.push([id, `Say who gets the money at ${name(id)}.`]);
    else if (!ids.includes(to)) found.push([id, `${labelOf(map.nodes.get(to))} has done nothing yet when ${name(id)} is reached, so the app does not know whom to pay.`]);
    if (!ids.some((at) => kindOf(map, at) === "hold")) found.push([id, `${name(id)} has nothing to pay out. Put a step that holds money before it.`]);
  }
  return found;
}

/** People who can keep held money waiting, because they have no time limit. */
export function moneyWaits(map) {
  const waiting = new Set();
  for (const hold of holdsIn(map)) {
    const seen = new Set([hold]);
    for (const at of seen) {
      if (at !== hold && ["pay", "stop"].includes(kindOf(map, at))) continue;
      if (isPerson(map, at) && map.out.get(at).length && !map.late.get(at).length) waiting.add(at);
      for (const edge of map.out.get(at)) if (!map.news.has(edge.id)) seen.add(edge.to);
    }
  }
  return [...waiting];
}

/** What answering as this person can cost: [{ box, ask } | { box, fixed }]. */
export const costsOf = (map, role) => holdsIn(map).filter((id) => payerOf(map, id) === role)
  .map((id) => ({ box: id, ...map.nodes.get(id).item.amount }));
