/**
 * JSON-LD blocks to SchemaThing trees. Handles `@graph`, arrays at any level, nested objects, `@id` references to other
 * nodes of the same block, `@type` as a string, a full URL or an array, `http` and `https` schema.org contexts, value objects
 * (`{"@value": ...}`) and several blocks per message. A block that is not valid JSON, is too large, or does not use the
 * schema.org vocabulary is skipped without a sound. Depth, node count and per-property counts are capped.
 */
import type { SchemaThing, SchemaValue } from '../model.ts';

const MAX_BLOCKS = 24;
const MAX_BLOCK_CHARS = 512 * 1024;
const MAX_NODES = 4000;
const MAX_DEPTH = 10;
const MAX_VALUES = 60;
const MAX_STRING = 4096;
const MAX_ROOTS = 64;
const SCHEMA_ORG = /^https?:\/\/(?:www\.)?schema\.org\/?$/i;
const SCHEMA_PREFIX = /^(?:https?:\/\/(?:www\.)?schema\.org\/|schema:)/i;
const TYPE_NAME = /^[A-Za-z][A-Za-z0-9]*$/;
const WRAPPERS = /^\s*(?:<!--|\/\*\s*<!\[CDATA\[\s*\*\/|\/\/\s*<!\[CDATA\[)/;

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type Node = { [key: string]: Json };

const isNode = (value: Json | undefined): value is Node => typeof value === 'object' && value !== null && !Array.isArray(value);

function usesSchemaOrg(context: Json | undefined): boolean {
  if (typeof context === 'string') return SCHEMA_ORG.test(context.trim());
  if (Array.isArray(context)) return context.some(usesSchemaOrg);
  if (isNode(context)) return Object.values(context).some((value) => typeof value === 'string' && SCHEMA_ORG.test(value.trim())) || usesSchemaOrg(context['@vocab']);
  return false;
}

function typeNames(value: Json | undefined): string[] {
  const list = Array.isArray(value) ? value : [value];
  const names: string[] = [];
  for (const entry of list) {
    const name = typeof entry === 'string' ? entry.trim().replace(SCHEMA_PREFIX, '') : '';
    if (TYPE_NAME.test(name) && names.length < 8) names.push(name);
  }
  return names;
}

interface Walk {
  nodes: number;
  readonly byId: Map<string, Node>;
}

/** Every node of the block that has an @id, so a reference such as {"@id": "#order"} can be followed. */
function indexIds(value: Json, walk: Walk, depth: number): void {
  if (depth > MAX_DEPTH || walk.nodes > MAX_NODES) return;
  walk.nodes += 1;
  if (Array.isArray(value)) {
    for (const entry of value.slice(0, MAX_VALUES)) indexIds(entry, walk, depth + 1);
  } else if (isNode(value)) {
    const id = value['@id'];
    if (typeof id === 'string' && id.length <= 512 && !walk.byId.has(id) && Object.keys(value).length > 1) walk.byId.set(id, value);
    for (const [key, child] of Object.entries(value)) if (key === '@graph' || !key.startsWith('@')) indexIds(child, walk, depth + 1);
  }
}

function convert(node: Node, walk: Walk, depth: number, path: ReadonlySet<Node>): SchemaThing {
  const props = new Map<string, SchemaValue[]>();
  const id = node['@id'];
  for (const [key, raw] of Object.entries(node)) {
    if (key.startsWith('@') || key.length > 80 || walk.nodes > MAX_NODES) continue;
    const values: SchemaValue[] = [];
    for (const entry of Array.isArray(raw) ? raw.slice(0, MAX_VALUES) : [raw]) {
      walk.nodes += 1;
      const value = convertValue(entry, walk, depth + 1, new Set([...path, node]));
      if (value !== undefined) values.push(value);
    }
    if (values.length > 0) props.set(key, values);
  }
  return { kind: 'schema', source: 'jsonld', types: typeNames(node['@type']), props, ...(typeof id === 'string' && id.length <= 512 ? { id } : {}) };
}

function convertValue(value: Json | undefined, walk: Walk, depth: number, path: ReadonlySet<Node>): SchemaValue | undefined {
  if (typeof value === 'string') return value.slice(0, MAX_STRING);
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (!isNode(value) || depth > MAX_DEPTH) return undefined;
  if ('@value' in value) {
    const inner = value['@value'];
    return typeof inner === 'string' ? inner.slice(0, MAX_STRING) : typeof inner === 'number' || typeof inner === 'boolean' ? inner : undefined;
  }
  // {"@id": "..."} alone is a reference to a node described elsewhere in the block.
  const target = Object.keys(value).length === 1 && typeof value['@id'] === 'string' ? walk.byId.get(value['@id']) : undefined;
  const node = target ?? value;
  if (path.has(node)) return undefined;
  return convert(node, walk, depth, path);
}

function collectRoots(value: Json, inherited: boolean, depth: number, out: Node[]): void {
  if (depth > MAX_DEPTH || out.length >= MAX_ROOTS) return;
  if (Array.isArray(value)) {
    for (const entry of value.slice(0, MAX_ROOTS)) collectRoots(entry, inherited, depth + 1, out);
  } else if (isNode(value)) {
    const schema = inherited || usesSchemaOrg(value['@context']);
    if (!schema) return;
    if ('@type' in value) out.push(value);
    const graph = value['@graph'];
    if (graph !== undefined) collectRoots(graph, true, depth + 1, out);
  }
}

/** Reads the text of each `application/ld+json` script. Returns the schema.org things found, in order. */
export function extractJsonLd(blocks: readonly string[]): SchemaThing[] {
  const things: SchemaThing[] = [];
  for (const block of blocks.slice(0, MAX_BLOCKS)) {
    if (block.length > MAX_BLOCK_CHARS) continue;
    let text = block.trim();
    if (WRAPPERS.test(text)) text = text.replace(WRAPPERS, '').replace(/(?:-->|\/\*\s*\]\]>\s*\*\/|\/\/\s*\]\]>)\s*$/, '').trim();
    let parsed: Json;
    try {
      parsed = JSON.parse(text) as Json;
    } catch {
      continue;
    }
    const roots: Node[] = [];
    collectRoots(parsed, false, 0, roots);
    if (roots.length === 0) continue;
    const walk: Walk = { nodes: 0, byId: new Map() };
    indexIds(parsed, walk, 0);
    walk.nodes = 0;
    for (const root of roots) {
      things.push(convert(root, walk, 0, new Set()));
      if (walk.nodes > MAX_NODES) break;
    }
  }
  return things;
}
