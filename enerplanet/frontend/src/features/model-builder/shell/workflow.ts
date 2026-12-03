/**
 * The default workflow the frame runs — a backend resource now, not a baked-in import.
 *
 * `toWorkflow` turns an untrusted configuration into a `Flow`, a `ModuleRegistry` and the seed ports, and
 * refuses a definition that could not be walked; `loadDefaultWorkflow` fetches the definition and composes
 * it with the seed.
 */

import devSeed from "./testdata/dev-flow.json";
import { workflowService } from "../workflows/service";
import { expand, type WorkflowLookup } from "../workflows/expand";
import { documentProblem, type RecommendedSection, type WorkflowDocument, type WorkflowNodeDocument, type WorkflowSummary } from "../workflows/types";
import type { WorkflowRef } from "../core/artefact";
import type { Flow, ModuleRegistry, SeedPorts } from "../core/flow";
import type { Module } from "../core/module";
import type { ModelData, PortKey } from "../core/ports";
import { MODULES } from "./moduleRegistry";
import type { BuilderModule } from "./contract";

/** A workflow as the frame needs it: where to walk, what to walk it with, and where the data starts. */
export interface Workflow {
  id: string;
  label: string;
  flow: Flow;
  registry: ModuleRegistry;
  /** Ports that exist before any node runs — the seed's own surface, which is what gates the first node. */
  seeds: SeedPorts;
  /** The projection the session starts from. */
  initial: ModelData;
  /** The seed file the definition names. Recorded rather than used, so the name is checkable against what is loaded. */
  seedFile: string;
  /** What a session artefact points at instead of carrying a copy of the flow (`core/artefact.ts`). */
  ref: WorkflowRef;
  /** The document this workflow was built from, kept whole so a consumer can read the definition. */
  document: WorkflowDocument;
  /** Resolves a subflow's workflow id to its document — what taking a subflow suggestion flattens through. */
  lookup: WorkflowLookup;
}

/**
 * Build a workflow from a definition, the modules it may place, the documents its subflows resolve through,
 * and the seed.
 */
export function toWorkflow(
  definition: unknown,
  entries: readonly BuilderModule[],
  lookup: WorkflowLookup,
  seed: Readonly<ModelData>,
): Workflow {
  const raw = asRecord(definition);

  const id = asString(raw.id)?.trim();
  if (id === undefined || id.length === 0) {
    throw new Error("[model-builder] the workflow has no id");
  }

  // A fragment is inserted into another flow, never run as one of its own.
  if (raw.isSubflow === true) {
    throw new Error(
      `[model-builder] workflow "${id}" is a fragment (isSubflow) — it is authored to be inserted into another flow and cannot be run on its own`,
    );
  }

  const document = parseDocument(raw, id);
  const registry = registryFrom(entries);
  const flow = expand(document, lookup, registry);

  return {
    id,
    label: document.label,
    flow,
    registry,
    seeds: Object.keys(seed) as PortKey[],
    initial: { ...seed },
    seedFile: asString(raw.seed) ?? "",
    ref: { id, version: document.version },
    document,
    lookup,
  };
}

/**
 * The document fields a flow needs, checked: at least one node, a unique id per node, a real version when one
 * is present, and a `recommended` list that parses.
 *
 * Shared with the end block rather than left inside `toWorkflow`. The end block is a document like any other
 * while NOT being a flow to run — and the one rule `toWorkflow` adds on top of these ("a fragment is not a
 * flow") is the one the end block must not inherit, since being appended is its whole purpose.
 */
function parseDocument(raw: Record<string, unknown>, id: string): WorkflowDocument {
  if (!Array.isArray(raw.nodes) || raw.nodes.length === 0) {
    throw new Error(`[model-builder] workflow "${id}" places no nodes`);
  }

  // Node ids must be present and unique among the nodes as authored.
  const seen = new Set<string>();
  raw.nodes.forEach((candidate, index) => {
    const nodeId = asString(asRecord(candidate).id);
    if (nodeId === undefined) {
      throw new Error(`[model-builder] workflow "${id}" node ${index} has no id`);
    }
    if (seen.has(nodeId)) {
      throw new Error(
        `[model-builder] workflow "${id}" has a duplicate node id "${nodeId}" — a node id is how history names a position`,
      );
    }
    seen.add(nodeId);
  });

  // A version that is present must be a real one: absent means 1.
  const rawVersion = raw.version;
  if (rawVersion !== undefined && (!Number.isInteger(rawVersion) || (rawVersion as number) < 1)) {
    throw new Error(`[model-builder] workflow "${id}" has an invalid version: ${String(rawVersion)}`);
  }

  const document: WorkflowDocument = {
    id,
    version: rawVersion === undefined ? 1 : (rawVersion as number),
    label: asString(raw.label) ?? id,
    nodes: raw.nodes as WorkflowNodeDocument[],
    // The follow-up sections a run may offer, carried through so the shell can read them off the finished terminal.
    ...(raw.recommended === undefined
      ? {}
      : { recommended: raw.recommended as RecommendedSection[] }),
  };

  // The `recommended` list is untrusted input, so it is refused here rather than mis-read after a run.
  const recommendedProblem = documentProblem(document);
  if (recommendedProblem !== undefined) {
    throw new Error(
      `[model-builder] workflow "${id}" has a malformed recommended list: ${recommendedProblem}`,
    );
  }

  return document;
}

/** The modules the frame may place, keyed by each module's own id. */
function registryFrom(entries: readonly BuilderModule[]): Record<string, Module> {
  const registry: Record<string, Module> = {};
  for (const entry of entries) registry[entry.module.id] = entry.module;
  return registry;
}

/** A flow's placements, without a session or a seed — what a structural block is read for. */
export interface WorkflowBlock {
  id: string;
  label: string;
  flow: Flow;
  document: WorkflowDocument;
  /** Resolves a subflow's workflow id to its document, as a `Workflow` does. */
  lookup: WorkflowLookup;
}

/**
 * The workflow the frame loads: a requested definition from the database, or the default one, with the seed
 * from the static import.
 *
 * @returns `undefined` when nothing matched — a data condition the shell reports, not an exception.
 */
export async function loadDefaultWorkflow(requestedId?: string): Promise<Workflow | undefined> {
  const { rows, lookup } = await listRows();
  const row =
    requestedId === undefined
      ? rows.find((entry) => entry.is_default)
      : rows.find((entry) => entry.definition.id === requestedId);
  if (row === undefined) return undefined;
  return toWorkflow(row.definition, MODULES, lookup, devSeed);
}

/**
 * The end block: the document marked `is_end`, expanded into the placements a flow ends on.
 *
 * Deliberately not a `Workflow`. The end document is authored `isSubflow`, because it is appended to a flow
 * rather than run on its own — which is exactly what `toWorkflow` refuses, and rightly. The resolver only needs
 * to know where the end block points, so that is all this reads.
 *
 * @returns `undefined` when nothing is marked — a data condition the shell reports, not an exception.
 */
export async function loadEndBlock(requestedId?: string): Promise<WorkflowBlock | undefined> {
  const { rows, lookup } = await listRows();
  const row =
    requestedId === undefined
      ? rows.find((entry) => entry.is_end)
      : rows.find((entry) => entry.definition.id === requestedId);
  if (row === undefined) return undefined;

  const raw = asRecord(row.definition);
  const id = asString(raw.id)?.trim();
  if (id === undefined || id.length === 0) {
    throw new Error("[model-builder] the workflow has no id");
  }

  const document = parseDocument(raw, id);
  return {
    id,
    label: document.label,
    flow: expand(document, lookup, registryFrom(MODULES)),
    document,
    lookup,
  };
}

/** The workflow list, and a lookup over every row's document — the one fetch both loaders make. */
async function listRows(): Promise<{ rows: WorkflowSummary[]; lookup: WorkflowLookup }> {
  const rows = await workflowService.list();
  // Every row's document, keyed by the document's own id — the id a subflow references.
  const byId = new Map(rows.map((entry) => [entry.definition.id, entry.definition]));
  return { rows, lookup: (workflowId) => byId.get(workflowId) };
}

/** Narrowing, because a definition arrives as `unknown` the moment it stops being a local import. */
function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}
