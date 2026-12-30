# Rendering audit

Baseline audited: `18184fe`, 2026-12-30. The registry is
[`spec/rendering/spec.json`](../spec/rendering/spec.json); the open gaps are the baseline in
[`spec/rendering/baseline.json`](../spec/rendering/baseline.json).

This first audit is by source inspection and the three declared source checks. It does not claim
browser evidence: focus, composition, layout and assistive behaviour were read from the rendering
code, not reproduced in Chromium. Clauses that need a real layout or focus engine stay `unverified`.
The browser probe is needed before those can be called `met` or closed.

## Result

No clause is `met`. Five are `violated`, four are `partial`, eight are `unverified`. Eight gaps are
open; none is S0.

| Clause | Verdict | Finding |
|---|---|---|
| R-01 model-trace label | partial | The label is only in the Run tab; the graph and story show run states without it (G-01, S1). |
| R-02 level hides only | unverified | No check covers every level change. |
| R-03 unknown fields | unverified | No check covers the open-and-save rendering path. |
| R-04 one state per paint | unverified | Painters are synchronous, but no snapshot is declared. |
| R-05 refusal paints nothing | unverified | Refusals are toasted on some paths only. |
| R-06 late results | violated | A decoded link is applied after an await without a request identity (G-02, S1). |
| R-07 waiting/empty/failed | partial | Empty and failure are shown; decoding a link has no waiting state (G-03, S2). |
| R-08 every connection | violated | An edge with a missing endpoint is silently omitted (G-04, S2). |
| R-09 drawing reachable | unverified | Phone-width clipping has not been measured. |
| R-10 stable drawing | unverified | No check pins rendered positions. |
| R-11 keep the person's place | violated | Panels are replaced; only focus by index and scroll return (G-05, S1). |
| R-12 composition survives | violated | Repaints replace the control; there is no composition handling (G-06, S1). |
| R-13 keyboard path | partial | Nodes are focusable; connecting still needs a port drag (G-07, S2). |
| R-14 state without colour | unverified | No check covers every painted state. |
| R-15 control names | unverified | No audit covers generated controls on all pages. |
| R-16 reduced motion | unverified | The preference is read; no check proves every movement stops. |
| R-17 link restores view | partial | The design and view travel; the level does not (G-08, S3). |

## Campaign order

1. G-02 and G-03: a link request has an identity and a visible waiting and failure state.
2. G-05 and G-06: a repaint no longer takes over the control the person is using.
3. G-01: the model-only boundary is visible where a run is watched.
4. G-04 and G-07: undrawn connections are reported; connections have a keyboard path.
5. G-08, then turn inspection verdicts into checks with browser evidence.

Each fix removes its gap from the baseline and must not add a new one.

Progress after the baseline audit: all eight gaps are closed and the baseline is empty. Sixteen
clauses are now `met` with whole-clause evidence: unit tests for unknown fields and non-colour state
cues, and Chromium scenarios covering levels, links, refusals, waiting states, edges, phone width,
determinism, inspector edits during composition, keyboard movement and connection, accessible names
and reduced motion. R-04 (one paint uses one state) remains `unverified`: paints are synchronous, but
no test bounds a paint to a single state snapshot.
