// A small client for a rholo node's web API: read, sign, send, and wait for the
// answer. Signing is done by rholo's own code (runner/), in this browser. The
// secret key never leaves it; only signatures do.
//
// Only for test networks, where money is worth nothing.

import { loadInterpreter } from "./runner.js";

// Reviewed current public chain identity (Rholo #729). A reset requires a
// separately reviewed pin, not trust in the first node response.
export const TESTNET = Object.freeze({
  name: "RChain testnet", url: "https://testnet.rhobot.net", shard: "/testnet",
  networkId: "testnet-b8ff68fc33437e42",
  genesisHash: "b8ff68fc33437e42528a340d8e69b13ccc4fc6be25b6bb8848362d7e77e38919",
});

const PRICE = 1; // the least the testnet takes
export const NO_MONEY = "There is not enough test money for this.";
const SECRET = /^[0-9a-f]{64}$/;
const BLOCK = /^[0-9a-f]{64}$/i;
const DEPLOY = /^[0-9a-f]{100,300}$/i;

export function newSecret() {
  return [...crypto.getRandomValues(new Uint8Array(32))].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

// The node's values ({ ExprMap: { data } } and so on) as plain ones. It leaves out Nil.
// A private name comes out as its number, which is good for looking there and nothing else.
export function plainExpr(expr) {
  const [[kind, { data }]] = Object.entries(expr);
  if (["ExprInt", "ExprBool", "ExprString", "ExprUri"].includes(kind)) return data;
  if (["ExprList", "ExprTuple", "ExprSet"].includes(kind)) return data.map(plainExpr);
  if (kind === "ExprMap") return Object.fromEntries(Object.entries(data).map(([key, value]) => [key, plainExpr(value)]));
  return data?.UnforgPrivate?.data ?? "…";
}

/**
 * Talk to a node as the holder of `secret`. Resolves to
 *   address, genesis     who this is, and which chain it is (the hash of its first block)
 *   settled()            what everybody agrees on: { hash, number, look(name) }. `number` is the
 *                        newest block's.
 *                        look() gives what is kept at a private name there, or undefined
 *   fund()               ask the network for free test money, and wait until it is settled
 *   deploy(term, limit)  sign, send and wait until it is settled: the one value
 *                        the term sent on its deploy id
 * `pause` is only shortened in tests.
 */
export async function connect({ secret, net = TESTNET, source, pause = 2000, tries = 60 }) {
  if (!SECRET.test(secret)) throw new Error("This browser's test key is damaged.");
  const url = String(net.url).replace(/\/+$/, "");
  const destination = new URL(url);
  if (!["http:", "https:"].includes(destination.protocol) ||
      destination.username || destination.password || destination.search || destination.hash ||
      typeof net.networkId !== "string" || !net.networkId ||
      typeof net.shard !== "string" || !net.shard || !BLOCK.test(net.genesisHash ?? "")) {
    throw new Error("A reviewed network, shard and genesis are required before signing.");
  }
  const genesis = net.genesisHash.toLowerCase();
  if (destination.hostname === "testnet.rhobot.net" &&
      (url !== TESTNET.url || net.networkId !== TESTNET.networkId ||
       net.shard !== TESTNET.shard || genesis !== TESTNET.genesisHash)) {
    throw new Error("The public Testnet signing identity does not match the reviewed pin.");
  }
  // Do not allow the caller to change the destination or pin during an async write.
  net = Object.freeze({ ...net, url, genesisHash: genesis });
  const { address_of: addressOf, sign_deploy: sign } = await loadInterpreter(source);
  const address = addressOf(secret);
  const rest = () => new Promise((resolve) => { setTimeout(resolve, pause); });

  async function call(path, body, again = 3, beforeRetry = null) {
    let response;
    try {
      response = await fetch(`${net.url}/api/${path}`, { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(30_000),
        ...(body !== undefined && { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }) });
    } catch {
      throw new Error(`The ${net.name} does not answer. Check the connection, or try again later.`);
    }
    const text = await response.text();
    let answer;
    try { answer = JSON.parse(text); } catch { answer = text; }
    if (response.status === 429 && again) { // asked too often; it was not looked at
      await rest();
      if (beforeRetry) await beforeRetry();
      return call(path, body, again - 1, beforeRetry);
    }
    if (response.status === 429) throw new Error(`The ${net.name} is busy. Try again in a moment.`);
    if (!response.ok) throw new Error(`The ${net.name} says no: ${String(answer?.error ?? answer?.message ?? text).slice(0, 200)}`);
    return answer;
  }

  async function status() {
    const now = await call("status");
    if (now?.shardId !== net.shard || now?.networkId !== net.networkId) {
      throw new Error(`This is not the ${net.name}: its network or shard differs.`);
    }
    return now;
  }

  // Fresh, strict observations before every write (and an admission retry).
  // No topology response or reused session can change the reviewed pin.
  async function verifyIdentity() {
    const now = await status();
    const topology = await call("v1/shards");
    const rows = Array.isArray(topology?.shards) ? topology.shards.filter((row) => row?.shardId === net.shard) : [];
    if (topology?.primaryShard !== net.shard || rows.length !== 1 || rows[0].primary !== true ||
        !BLOCK.test(rows[0].genesisHash ?? "") || rows[0].genesisHash.toLowerCase() !== genesis) {
      throw new Error(`The ${net.name} topology does not match the reviewed genesis.`);
    }
    const zero = await call("blocks/0/0");
    if (!Array.isArray(zero) || zero.length !== 1 || zero[0]?.blockNumber !== 0 ||
        zero[0].shardId !== net.shard || !BLOCK.test(zero[0].blockHash ?? "") ||
        zero[0].blockHash.toLowerCase() !== genesis) {
      throw new Error(`The ${net.name} height-zero block does not match the reviewed genesis.`);
    }
    return now;
  }

  await verifyIdentity();

  // Reads only what the network has settled. What is merely in a block can still
  // be set aside when the validators put their blocks together.
  // Each validator makes its own block of every height, and the last settled one
  // knows nothing of the others beside it. They come together where a block of the
  // next height begins, so that is where to look. On a quiet network nothing more
  // may be settled for days.
  // It only looks things up. Asking a node to run a term to find something out
  // needs more than a small one has to spare.
  async function settled() {
    const { blockInfo: last } = await call("last-finalized-block");
    const recent = await call("blocks/10");
    const next = recent.find(({ blockNumber }) => blockNumber === last.blockNumber + 1);
    const { blockHash } = next ?? last;
    return { hash: blockHash, number: Math.max(last.blockNumber, ...recent.map(({ blockNumber }) => blockNumber)),
      async look(name) {
        const { expr } = await call("data-at-name-by-block-hash", { name: { ExprUnforg: { data: { UnforgPrivate: { data: name } } } }, blockHash, usePreStateHash: Boolean(next) });
        return expr.length ? plainExpr(expr[0]) : undefined;
      } };
  }

  // Wait until the network has settled a deploy, and say what came of it. To go
  // on before that is not only unsure: rholo c3e15ee8 stopped for everybody when
  // test money was spent before it was settled.
  async function outcome(id) {
    if (!DEPLOY.test(id ?? "")) throw new Error("The network did not give a valid deploy signature.");
    let stage;
    for (let turn = 0; turn < tries; turn += 1) {
      try {
        const receipt = await call(`v1/deploy-settlement/${id}`);
        stage = receipt?.stage;
        const success = stage === "finalizedSuccess";
        const failure = stage === "finalizedError";
        if ((success || failure) && receipt.deployId === id && receipt.finalized === true &&
            receipt.settlementConfirmed === success && BLOCK.test(receipt.blockHash ?? "") &&
            Number.isSafeInteger(receipt.blockNumber) && receipt.blockNumber > 0) {
          const state = await call(`v1/deploy-status/${id}`);
          const processed = success ? state?.ProcessedWithSuccess : state?.ProcessedWithError;
          const other = success ? state?.ProcessedWithError : state?.ProcessedWithSuccess;
          if (processed && !other && processed.block?.blockHash === receipt.blockHash &&
              processed.block.blockNumber === receipt.blockNumber && processed.block.shardId === net.shard) {
            const block = await call(`v1/block/${receipt.blockHash}`);
            const info = block?.blockInfo;
            const matches = Array.isArray(block?.deploys) ? block.deploys.filter((deploy) => deploy?.sig === id) : [];
            // Verify the exact inclusion rather than the node-local stage alone.
            if (info?.blockHash === receipt.blockHash && info.blockNumber === receipt.blockNumber &&
                info.shardId === net.shard && Array.isArray(info.rejectedDeploys) &&
                !info.rejectedDeploys.includes(id) && matches.length === 1 &&
                matches[0].errored === failure &&
                await call(`is-finalized/${receipt.blockHash}`) === true) {
              await verifyIdentity();
              if (failure) return { error: sayError(processed.deployError) };
              if (Array.isArray(processed.deployResult)) return { result: processed.deployResult };
            }
          }
        }
      } catch { /* one lost question does not undo the deploy */ }
      await rest();
    }
    const error = new Error(stage === "includedUnfinalized"
      ? `The ${net.name} has it, but has not settled it yet. Look again in a minute before trying again.`
      : `The ${net.name} has not proved the deploy yet. It may still happen: look again in a minute before trying again.`);
    error.deployId = id;
    throw error;
  }

  async function fund() {
    await verifyIdentity();
    let drip;
    try {
      drip = await call("faucet", { address }, 3, verifyIdentity);
    } catch (error) {
      if (/address is already funded in finalized state/.test(error.message)) {
        await verifyIdentity();
        return; // this explicit node reply names the prior finalized funding
      }
      throw error;
    }
    const failed = drip.status === "failed" || !drip.deployId ? drip.deployError ?? "the network did not say why" : (await outcome(drip.deployId)).error;
    if (failed) throw new Error(`No test money came: ${failed}`);
  }

  async function deploy(term, limit) {
    const now = await verifyIdentity();
    if (now.acceptsDeploys === false) throw new Error(`The ${net.name} takes nothing new at the moment. Try again later.`);
    if (!Number.isSafeInteger(now.latestBlockNumber) || now.latestBlockNumber < 2) {
      throw new Error(`The ${net.name} does not report a usable deploy anchor.`);
    }
    const signed = JSON.parse(sign(secret, term, net.shard, genesis, Date.now(), limit, PRICE, now.latestBlockNumber - 1));
    let reply;
    try {
      reply = await call("deploy", signed, 3, verifyIdentity);
    } catch (error) {
      // A lost POST response is not proof the signed deploy was refused.
      error.deployId = signed.signature;
      throw error;
    }
    const admitted = typeof reply === "string" && /^Success!\s*DeployId is:\s*([0-9a-f]+)\s*$/i.exec(reply);
    if (!admitted || admitted[1].toLowerCase() !== signed.signature.toLowerCase()) {
      const error = new Error(`The ${net.name} did not confirm this deploy. It may still happen: look again before trying again.`);
      error.deployId = signed.signature;
      throw error;
    }
    const { result, error } = await outcome(signed.signature);
    if (error) throw new Error(error);
    if (result.length !== 1) throw new Error("the contract did not answer");
    return plainExpr(result[0]);
  }

  return { net, address, genesis, settled, fund, deploy };
}

function sayError(text) {
  if (/insufficient|pre-?charge/i.test(text)) return NO_MONEY;
  if (/phlo/i.test(text)) return "This took more work than was paid for.";
  return `The network could not do it: ${String(text).slice(0, 200)}`;
}
