/**
 * The workflow document: its slug, how one is built from a chain, and how it is copied out.
 */

import { isSubflowNode, type WorkflowDocument, type WorkflowNodeDocument } from "./types";

/** A definition's id, derived from its label: transliterated, lowercased, runs of non-alphanumerics to dashes. */
export function slugify(label: string): string {
  return label
    .trim()
    .toLowerCase()
    .replace(/ä/g, "ae")
    .replace(/ö/g, "oe")
    .replace(/ü/g, "ue")
    .replace(/ß/g, "ss")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** The three kinds a document can be: a flow of its own, a fragment spliced in, or the end block. */
export type DocumentKind = "flow" | "subflow" | "end";

/** A new document from a label (`version` 1); `kind` marks a fragment or the end block. */
export function newDocument(label: string, kind: DocumentKind = "flow"): WorkflowDocument {
  return {
    id: slugify(label),
    version: 1,
    label,
    ...(kind === "subflow" ? { isSubflow: true } : {}),
    ...(kind === "end" ? { isEnd: true } : {}),
    nodes: [],
  };
}

/** The document a save writes: the stored document (`base`) with the chain on screen as its `nodes`. */
export function documentWithNodes(
  base: WorkflowDocument,
  nodes: readonly WorkflowNodeDocument[],
): WorkflowDocument {
  return { ...base, nodes: [...nodes] };
}

/** The order a document is written in — for people and for diffs. */
const DOCUMENT_KEY_ORDER = ["id", "version", "label", "description", "isSubflow", "isEnd", "seed", "nodes", "recommended"] as const;

/** The same, per node, for a module node. A node carries no execution flags — `auto` is the module's (`Module.auto`). */
const NODE_KEY_ORDER = ["id", "moduleId", "label"] as const;

/** The same, per node, for a subflow node: its kind's fields, ordered as a person writes them. */
const SUBFLOW_NODE_KEY_ORDER = ["id", "workflows", "label"] as const;

/** The same, per recommended section: its fields, ordered as the workflow builder writes them. */
const SECTION_KEY_ORDER = ["key", "label", "description", "nodes"] as const;

/** Keys in `order` first, then anything else in the order it arrived. */
function ordered(record: Record<string, unknown>, order: readonly string[]): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const key of order) {
    if (key in record) result[key] = record[key];
  }
  for (const [key, value] of Object.entries(record)) {
    if (!(key in result)) result[key] = value;
  }
  return result;
}

/** The text the copy button writes: the stored document, pretty-printed in the order a person writes it. */
export function copyPayload(document: WorkflowDocument): string {
  const orderedNode = (node: WorkflowNodeDocument): Record<string, unknown> => {
    const record = node as unknown as Record<string, unknown>;
    return ordered(record, isSubflowNode(node) ? SUBFLOW_NODE_KEY_ORDER : NODE_KEY_ORDER);
  };
  const nodes = (document.nodes ?? []).map(orderedNode);
  const recommended =
    document.recommended === undefined
      ? undefined
      : document.recommended.map((section) =>
          ordered(
            {
              ...(section as unknown as Record<string, unknown>),
              nodes: (section.nodes ?? []).map(orderedNode),
            },
            SECTION_KEY_ORDER,
          ),
        );
  const canonical = ordered(
    {
      ...(document as unknown as Record<string, unknown>),
      nodes,
      ...(recommended === undefined ? {} : { recommended }),
    },
    DOCUMENT_KEY_ORDER,
  );
  return `${JSON.stringify(canonical, null, 2)}\n`;
}
