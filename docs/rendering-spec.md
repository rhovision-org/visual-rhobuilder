# Rendering specification

This document states what the pages of Visual RhoBuilder must render. It is about observable behaviour:
what a person sees and can operate. It is not a style guide, a component API or a promise about how
the DOM is built. Target clauses live here; observed conformance and open gaps live in
[`spec/rendering/spec.json`](../spec/rendering/spec.json). A clause is only `met` when a whole-clause
check proves it; inspection can show a gap, never a pass.

The specification covers every rendered surface of `index.html`, `cooperation.html` and `design.html`:
the graph and its writing, the run and its trace, the inspector and forms, the app and trust views,
the cooperation view, help and the level switch. It does not cover visual taste, copy or performance,
except where one of those hides or misstates a rendered fact.

The model boundary is part of rendering: a modelled run must never look like it happened on Rholo.

## Truth and projection

### R-01 — A run is labelled as a model trace

Every surface that shows a run state says it is a model trace, not Rholo execution evidence, at the
place the state is shown and not only in another tab.

### R-02 — Level changes visibility only

Changing the level of detail hides or shows controls. It does not change the design, the run, the
selected node or any other rendered fact.

### R-03 — Unknown fields survive a round trip

Opening a design, drawing it and saving it preserves fields the page does not know.

## Frames and timing

### R-04 — One paint uses one state

Everything painted in one frame comes from the same design, run and selection, never a mixture of
before and after a change.

### R-05 — A rejected change paints nothing

A change that is refused leaves the rendered design, run and selection as they were, and shows the
refusal as a visible state.

### R-06 — A late result cannot replace newer input

An asynchronous result is painted only for the action that requested it. If the person has since
opened another design or changed the selection, the late result is discarded.

### R-07 — Waiting, empty and failed are rendered

Work in progress, an empty design and a failed action each have a visible state where the result will
appear. None is shown as a blank area or as the previous successful result.

## Graph

### R-08 — Every connection is drawn or reported

A connection in the design whose endpoints are on the graph is drawn. A connection whose endpoint
cannot be drawn is reported, not silently omitted.

### R-09 — The drawing is reachable

Nodes and connections can be brought into view at desktop and phone widths; nothing needed to read
the process is permanently clipped or covered.

### R-10 — The same inputs give the same drawing

The same design, level and viewport produce the same node and connection positions, except where the
person has moved a node.

## Interaction

### R-11 — A repaint keeps the person's place

A repaint caused by something else preserves focus, the caret, the selected text and the scroll
position of the control in use.

### R-12 — A repaint does not end composition

Text being composed with an input method is not committed or discarded by an unrelated repaint.

### R-13 — Pointer operations have a keyboard path

Every change available by dragging or clicking has a path using only the keyboard, and the keyboard
path is stated where the operation is offered.

## Meaning

### R-14 — Run and outcome states are readable without colour

Every state the page paints, including waiting, delivered, refused, wrong and needs attention, has a
text or shape cue in addition to colour.

### R-15 — Controls have names

Every button, field and interactive drawing element has a name that says what it does or what it
represents.

### R-16 — Motion follows the person's preference

With reduced motion requested, no animation or timed movement is needed to read or operate the page.

## Navigation

### R-17 — A copied link restores what was shown

A link made by the page restores the design, the view and the level of detail that were current when
it was copied.

## Evidence and change

Run `npm run rendering:audit`. It validates the registry against this document, evaluates the declared
checks and compares open gaps with [`spec/rendering/baseline.json`](../spec/rendering/baseline.json).
A gap that is fixed must be removed from the baseline in the same change; a new gap must be added to
the registry and the baseline together, with its negative evidence, so the increase is visible in
review. A gap leaves the baseline once the fault is gone from the code and a check pins the
replacement. The clause stays `partial` until a whole-clause check, usually involving the browser,
supports `met`.

Gaps are ranked S0 (claims execution or shows an unreached state), S1 (loses input or acts on stale
state), S2 (blocks access or hides graph content) and S3 (misleading but recoverable).
