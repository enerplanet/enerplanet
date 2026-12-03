/**
 * `model-variant`'s draft — the variant's name, held outside React and shared by every region.
 *
 * The name the sidebar collects has to reach `run()`: this module's own "create variant" press runs it, and the
 * frame's continue runs it too, and neither knows about this component's state. So the name lives here, the way
 * `model-start`'s typed name does, and `run()` reads it at the press to name the model the gateway copies.
 *
 * Keyed on the node, so nothing collected on one node reaches another. `subscribe`/`getDraft` are the pair
 * `useSyncExternalStore` wants, which is what lets the field be controlled by the draft and still re-render.
 * `null` means "nothing collected": the field falls back to the suggested name, and `run()` to the gateway's own
 * versioned title.
 */

import { useSyncExternalStore } from "react";
import { fingerprint } from "@model-builder/core";

/** The name held for one node, plus the node it was collected for. */
let heldFor: string | null = null;
let held: string | null = null;
const listeners = new Set<() => void>();

/** What is held, whichever node holds it; `null` when nothing has been collected. */
export function getDraft(): string | null {
  return held;
}

/** Replace what is held, notifying only when it actually changed. */
function replace(next: string | null): void {
  if (fingerprint(next) === fingerprint(held)) return;
  held = next;
  for (const listener of [...listeners]) listener();
}

/**
 * Hold `name` for `nodeId`, dropping anything held for a different node. Also the way a node change clears the
 * draft (`hold(nodeId)`), because collecting is what a node owns and nothing may cross between them.
 */
export function hold(nodeId: string, name?: string): void {
  if (heldFor !== nodeId) {
    heldFor = nodeId;
    replace(name ?? null);
    return;
  }
  if (name !== undefined) replace(name);
}

/** Take what is held and leave nothing behind: a gesture's value is consumed by the run it triggers. */
export function takeDraft(): string | null {
  const taken = held;
  heldFor = null;
  replace(null);
  return taken;
}

/** Subscribe to changes. The shape `useSyncExternalStore` wants, exported so it can also be tested directly. */
export function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The draft, shared by every region of this module. Re-renders the region when it changes. */
export function useDraft(): string | null {
  return useSyncExternalStore(subscribe, getDraft, getDraft);
}
