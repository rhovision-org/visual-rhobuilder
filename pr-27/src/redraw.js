// Replace a panel's children without taking over the control somebody is using.
// A repaint during input-method composition waits until composition ends.

const deferred = new WeakMap();

function bind(container) {
  if (container.dataset.redrawBound) return;
  container.dataset.redrawBound = "1";
  container.addEventListener("compositionstart", () => {
    container.dataset.composing = "1";
  }, true);
  container.addEventListener("compositionend", () => {
    delete container.dataset.composing;
    const next = deferred.get(container);
    if (!next) return;
    deferred.delete(container);
    // Let the input and change handlers for the committed text run first.
    setTimeout(() => {
      if (container.isConnected) redraw(container, next);
    }, 0);
  }, true);
}

function snapshotControl(control) {
  const saved = { value: undefined, checked: undefined, selection: null };
  if (typeof control.value === "string") saved.value = control.value;
  if (typeof control.checked === "boolean") saved.checked = control.checked;
  try {
    if (typeof control.selectionStart === "number") {
      saved.selection = [control.selectionStart, control.selectionEnd, control.selectionDirection];
    }
  } catch { /* a control whose type has no text selection */ }
  return saved;
}

function sameControl(before, after) {
  if (before.tagName !== after.tagName) return false;
  if (before.id || after.id) return before.id === after.id;
  return (before.getAttribute("name") ?? "") === (after.getAttribute("name") ?? "");
}

function restoreControl(control, saved) {
  if (saved.value !== undefined && control.value !== saved.value) control.value = saved.value;
  if (saved.checked !== undefined) control.checked = saved.checked;
  if (saved.selection) {
    try { control.setSelectionRange(...saved.selection); } catch { /* not a text control */ }
  }
}

export function redraw(container, children) {
  bind(container);
  const next = children.flat().filter(Boolean);
  if (container.dataset.composing) {
    deferred.set(container, next);
    return;
  }
  const before = [...container.querySelectorAll("input, select, textarea, button")];
  const active = document.activeElement;
  const index = before.indexOf(active);
  const previous = index >= 0 ? before[index] : null;
  const saved = previous ? snapshotControl(previous) : null;
  const { scrollTop } = container;
  container.replaceChildren(...next);
  container.scrollTop = scrollTop;
  if (index < 0) return;
  const after = [...container.querySelectorAll("input, select, textarea, button")][index];
  if (!after || !sameControl(previous, after)) return;
  restoreControl(after, saved);
  after.focus({ preventScroll: true });
}
