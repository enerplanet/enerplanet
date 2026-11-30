/**
 * The bar's actions: the bar's save, and the plain "one interactive step" utility.
 */

import type { Flow, FlowNode, ModuleRegistry } from "../core/flow";
import { position } from "../core/position";
import { isAutoModule } from "../core/module";
import { runTarget } from "../core/rerun";
import type { Engine } from "../core/engine";
import type { Store } from "../core/store";
import type { WorkflowRef } from "../core/artefact";
import { saveModel, type SaveOutcome } from "../save/saveModel";
import type { ModelGateway } from "../save/gateway";

/**
 * Run one placement of the session, stamped with the placement itself or a successor placement.
 *
 * Both of the frame's run paths go through this — the step the user presses and the automatic one — because the
 * rule has to hold in both: a placement that never ran is filled, and one that already has a commit gets a
 * SUCCESSOR placement. That is what makes a re-run a new entry in the list rather than a second commit under an
 * id history already knows. It is also what lets the step the re-run came from settle back to done once its
 * output is present again, so the frontier moves forward instead of being held where the work was missed.
 *
 * Unlike `core/rerun.ts`'s `runPlacement`, a refusal is NOT swallowed here: the frame has to show it. Skipping is
 * the walker's behaviour, and the walker is not the frame.
 *
 * @returns the id the run sealed under, or `undefined` when the module is unknown.
 */
export async function runPlacementOf(request: {
  /** The stored/placed flow the session carries — not the transcript, which `runTarget` derives itself. */
  placed: Flow;
  registry: ModuleRegistry;
  store: Store;
  engine: Engine;
  placement: FlowNode;
}): Promise<string | undefined> {
  const { placed, registry, store, engine, placement } = request;

  const module = registry[placement.moduleId];
  if (module === undefined) return undefined;

  const target = runTarget(placed, store, placement);
  await engine.runModule(module, isAutoModule(module) ? { ...target, auto: true } : target);
  return target.id;
}

/**
 * Walk forward one interactive step: run the node the session sits on, and keep going while the flow lands on
 * an `auto` node.
 *
 * @returns the placement ids it ran, in order.
 */
export async function continueStep(request: {
  flow: Flow;
  registry: ModuleRegistry;
  store: Store;
  engine: Engine;
}): Promise<string[]> {
  const { flow, registry, store, engine } = request;
  const ran: string[] = [];

  for (let guard = 0; guard <= flow.length; guard += 1) {
    const at = position(flow, registry, store);
    if (at.complete) break;

    const node = flow[at.index];
    const module = registry[node.moduleId];
    if (module === undefined) break;

    await engine.runModule(module, {
      id: node.id,
      moduleId: node.moduleId,
      ...(isAutoModule(module) ? { auto: true } : {}),
    });
    ran.push(node.id);

    // An automatic module is not a place anyone can act, so keep walking past it.
    if (!isAutoModule(module)) break;
  }

  return ran;
}

export interface SessionSaveRequest {
  store: Store;
  flow: Flow;
  registry: ModuleRegistry;
  /** What the artefact points at instead of copying — the flow is immutable and shared. */
  workflow: WorkflowRef;
  /** Absent on a first save: Call A creates the model, and its id comes back for Call B's foreign key. */
  modelId?: number;
  workspaceId?: number;
  draftId?: string;
  userId?: string;
}

/** The workflow bar's save: Call A (the legacy payload) then Call B (the session artefact), status `incomplete`. */
export async function saveSession(
  gateway: ModelGateway,
  request: SessionSaveRequest,
): Promise<SaveOutcome> {
  return saveModel(gateway, { ...request, status: "incomplete" });
}
