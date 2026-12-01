/**
 * `model-start`'s draft, held outside React and shared by every region.
 *
 * What the form has collected and the flow has not committed — the typed name above all. It lives here rather
 * than in the sidebar's React state because `run()` is called by the FRAME's continue, which knows nothing about
 * this component: `run` reads this draft, the same way `area-draw`'s `run` reads its drawn rings.
 *
 * Keyed on the node, so nothing collected on one node reaches another. `subscribe`/`getDraft` are the pair
 * `useSyncExternalStore` wants, which is what lets the form be controlled by the draft and still re-render.
 */

import { useSyncExternalStore } from "react";
import { fingerprint, type ModelData } from "@model-builder/core";

/** Values collected for one node, plus the node they were collected for. */
let heldFor: string | null = null;
let held: Partial<ModelData> = {};
const listeners = new Set<() => void>();

/** What is held, whichever node holds it. */
export function getDraft(): Partial<ModelData> {
  return held;
}

/** Replace what is held, notifying only when it actually changed. */
function replace(next: Partial<ModelData>): void {
  // An `undefined` value DROPS the key: a gesture that unsets a choice (the region select's empty option) has to be
  // able to say so, and a merged `{region: undefined}` must not survive as a held region.
  const kept = Object.fromEntries(
    Object.entries(next).filter(([, value]) => value !== undefined),
  ) as Partial<ModelData>;
  if (fingerprint(kept) === fingerprint(held)) return;
  held = kept;
  for (const listener of [...listeners]) listener();
}

/**
 * Hold `values` for `nodeId`, dropping anything held for a different node. Also the way a node change clears the
 * draft (`hold(nodeId)`), because collecting is what a node owns and nothing may cross between them.
 */
export function hold(nodeId: string, values: Partial<ModelData> = {}): void {
  if (heldFor !== nodeId) {
    heldFor = nodeId;
    replace({ ...values });
    return;
  }
  replace({ ...held, ...values });
}

/** Take what is held and leave nothing behind: a gesture's values are consumed by the run it triggers. */
export function takeDraft(): Partial<ModelData> {
  const taken = held;
  heldFor = null;
  replace({});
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
export function useDraft(): Partial<ModelData> {
  return useSyncExternalStore(subscribe, getDraft);
}
