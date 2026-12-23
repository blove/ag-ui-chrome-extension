/**
 * The component catalog a generative-UI surface is checked against (design U2).
 *
 * EXACT when the wire says it: CopilotKit's renderer ships the app's catalog in
 * `RunAgentInput.context`, as the entry described by `A2UI_SCHEMA_CONTEXT_DESCRIPTION` whose value is
 * `JSON.stringify({ catalogId, components: { Name: { allOf: [...] } } })`
 * (`@copilotkit/a2ui-renderer` `extractCatalogComponentSchemas`; the middleware reads the same entry).
 * A Threadplane render report's registry (part A2) is exact too, names only.
 *
 * INFERRED otherwise: the basic catalog of the surface's A2UI version (v0.9, or 1.0, Threadplane's
 * default from 0.5.0-rc.0), which both frameworks register by default. It is a guess about the
 * app — an app is free to register more — so every finding made against it says so. Threadplane's
 * registry is never on the wire.
 *
 * Pure and Chrome-free.
 */
import type { Run } from '../model/types';
import { ownCatalogId } from './a2ui-v1';
import type { GenuiComponent, GenuiFramework, GenuiRequest, GenuiSurface } from './extract';

/** Threadplane's id for the basic catalog (`@threadplane/a2ui` `A2UI_BASIC_CATALOG_ID`). */
export const THREADPLANE_BASIC_CATALOG_ID = 'https://a2ui.org/specification/v0_9/catalogs/basic/catalog.json';
/** CopilotKit's id for the same catalog (`a2ui-renderer` `BASIC_CATALOG_ID`, the middleware's default). */
export const COPILOTKIT_BASIC_CATALOG_ID = 'https://a2ui.org/specification/v0_9/basic_catalog.json';
export const BASIC_CATALOG_IDS: readonly string[] = [THREADPLANE_BASIC_CATALOG_ID, COPILOTKIT_BASIC_CATALOG_ID];
/** A2UI 1.0's own id for its basic catalog (`@threadplane/a2ui` `basicCatalogId`). */
export const A2UI_1_0_BASIC_CATALOG_ID = 'https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json';

/**
 * The context-entry description CopilotKit's renderer and `@ag-ui/a2ui-middleware` (v0.0.10) both
 * match by exact equality. Byte-identical to theirs, em dash included.
 */
export const A2UI_SCHEMA_CONTEXT_DESCRIPTION =
  'A2UI Component Schema — available components for generating UI surfaces. Use these component names and properties when creating A2UI operations.';

/**
 * The A2UI v0.9 basic catalog: each component and the props its schema requires, in catalog order.
 * Derived from Threadplane's `libs/a2ui/schemas/basic-catalog.json` (`components.<Name>.allOf[].required`,
 * less `component`, which every component carries).
 */
export const BASIC_CATALOG_REQUIRED: Readonly<Record<string, readonly string[]>> = {
  Text: ['text'],
  Image: ['url'],
  Icon: ['name'],
  Video: ['url'],
  AudioPlayer: ['url'],
  Row: ['children'],
  Column: ['children'],
  List: ['children'],
  Card: ['child'],
  Tabs: ['tabs'],
  Modal: ['trigger', 'content'],
  Divider: [],
  Button: ['child', 'action'],
  TextField: ['label'],
  CheckBox: ['label', 'value'],
  ChoicePicker: ['options', 'value'],
  Slider: ['value', 'max'],
  DateTimeInput: ['value'],
};
/** What the 1.0 basic catalog requires differently: the same 18 components, and one more prop. */
const BASIC_CATALOG_REQUIRED_1_0: typeof BASIC_CATALOG_REQUIRED = { ...BASIC_CATALOG_REQUIRED, TextField: ['label', 'value'] };

export type CatalogBasis = 'exact' | 'inferred';

export interface CatalogComponent {
  /** Props the schema requires, besides `id` and `component`. */
  readonly required: readonly string[];
}

export interface GenuiCatalog {
  readonly basis: CatalogBasis;
  readonly source: 'copilotkit-context' | 'a2ui-basic' | 'registry';
  /** The id this catalog is advertised under, when it has one. */
  readonly catalogId?: string;
  /** Every id a surface may name and still mean this catalog. */
  readonly ids: readonly string[];
  readonly components: ReadonlyMap<string, CatalogComponent>;
  /** False when the source names components without their schemas (a registry). */
  readonly knowsRequired: boolean;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** The inferred basic catalog: in v0.9 advertised under `framework`'s own id for it, in 1.0 under one id. */
export function basicCatalog(framework: GenuiFramework, version: 'v0.9' | 'v1.0' = 'v0.9'): GenuiCatalog {
  const v1 = version === 'v1.0';
  const v09Id = framework === 'copilotkit' ? COPILOTKIT_BASIC_CATALOG_ID : THREADPLANE_BASIC_CATALOG_ID;
  return {
    basis: 'inferred',
    source: 'a2ui-basic',
    catalogId: v1 ? A2UI_1_0_BASIC_CATALOG_ID : v09Id,
    ids: v1 ? [A2UI_1_0_BASIC_CATALOG_ID] : BASIC_CATALOG_IDS,
    components: new Map(
      Object.entries(v1 ? BASIC_CATALOG_REQUIRED_1_0 : BASIC_CATALOG_REQUIRED).map(([name, required]) => [name, { required }]),
    ),
    knowsRequired: true,
  };
}

/** An exact catalog of names only — what a renderer reports it has registered. */
export function registryCatalog(names: readonly string[]): GenuiCatalog {
  return {
    basis: 'exact',
    source: 'registry',
    ids: [],
    components: new Map(names.map((name) => [name, { required: [] }])),
    knowsRequired: false,
  };
}

/** `required` at the schema's top level and in each inline `allOf` member, without `component`/`id`. */
function requiredOf(schema: unknown): string[] {
  if (!isObject(schema)) return [];
  const names: string[] = [];
  const take = (part: unknown): void => {
    if (!isObject(part) || !Array.isArray(part.required)) return;
    for (const name of part.required) {
      if (typeof name === 'string' && name !== 'component' && name !== 'id' && !names.includes(name)) names.push(name);
    }
  };
  take(schema);
  if (Array.isArray(schema.allOf)) schema.allOf.forEach(take);
  return names;
}

/**
 * The app's catalog from a request's `RunAgentInput`, or `undefined` when the request does not
 * carry the A2UI schema entry, or carries one that is not a `{ catalogId?, components }` object.
 * Never throws: the input is whatever the page sent.
 */
export function contextCatalog(input: unknown): GenuiCatalog | undefined {
  try {
    if (!isObject(input) || !Array.isArray(input.context)) return undefined;
    const entry: unknown = input.context.find(
      (candidate: unknown) => isObject(candidate) && candidate.description === A2UI_SCHEMA_CONTEXT_DESCRIPTION,
    );
    if (!isObject(entry)) return undefined;
    let value: unknown = entry.value;
    if (typeof value === 'string') {
      try {
        value = JSON.parse(value) as unknown;
      } catch {
        return undefined;
      }
    }
    if (!isObject(value) || !isObject(value.components)) return undefined;
    const catalogId = typeof value.catalogId === 'string' && value.catalogId !== '' ? value.catalogId : undefined;
    const components = new Map<string, CatalogComponent>();
    for (const [name, schema] of Object.entries(value.components)) components.set(name, { required: requiredOf(schema) });
    return {
      basis: 'exact',
      source: 'copilotkit-context',
      ...(catalogId !== undefined ? { catalogId } : {}),
      ids: catalogId !== undefined ? [catalogId] : [],
      components,
      knowsRequired: true,
    };
  } catch {
    return undefined;
  }
}

export interface CatalogContext {
  readonly runs: readonly Run[];
  readonly requests: readonly GenuiRequest[];
  /**
   * The component names a Threadplane renderer reported it has registered (part A2's render
   * report), when there is one: an exact catalog for that app's surfaces.
   */
  readonly registry?: readonly string[];
  /**
   * The registry one surface's renderer reported, when the reports are per surface (the UI tab
   * reads the latest render report whose `surface` is this surface's id). Wins over `registry`.
   */
  readonly registryFor?: (surface: GenuiSurface) => readonly string[] | undefined;
}

/**
 * The catalog `surface` is checked against, or `undefined` when nothing on the wire says which
 * catalog it renders with.
 *
 * - A Threadplane surface with a reported registry (`registryFor`, else `registry`): that registry
 *   (exact, names only).
 * - A CopilotKit surface whose run's request carried the schema context entry: that (exact).
 * - An A2UI v0.9 surface naming no catalog, or a basic one: the basic catalog (inferred). A surface
 *   naming some other catalog is rendered with one we cannot see, so it gets none.
 * - An A2UI 1.0 surface that names the 1.0 basic catalog, or has a component that does: that catalog
 *   (inferred). 1.0 has no default to fall back on.
 * - json-render, A2UI v0.8 or an unknown version, and a lifecycle-only placeholder: none.
 */
export function catalogForSurface(surface: GenuiSurface, context: CatalogContext): GenuiCatalog | undefined {
  const registry = surface.framework === 'threadplane' ? (context.registryFor?.(surface) ?? context.registry) : undefined;
  if (registry !== undefined) return registryCatalog(registry);
  if (surface.format !== 'a2ui') return undefined;
  if (surface.framework === 'copilotkit' && surface.runId !== undefined) {
    const run = context.runs.find((candidate) => candidate.runId === surface.runId);
    const request = run === undefined ? undefined : context.requests.find((candidate) => candidate.connId === run.connId);
    const exact = request === undefined ? undefined : contextCatalog(request.input);
    if (exact !== undefined) return exact;
  }
  const { a2uiVersion, catalogId } = surface;
  if (a2uiVersion !== 'v0.9' && a2uiVersion !== 'v1.0') return undefined;
  const basic = basicCatalog(surface.framework, a2uiVersion);
  if (catalogId !== undefined && basic.ids.includes(catalogId)) return basic;
  if (a2uiVersion === 'v0.9') return catalogId === undefined ? basic : undefined;
  return [...surface.components.values()].some(({ props }) => ownCatalogId(props) === basic.catalogId) ? basic : undefined;
}

/**
 * Whether `catalog` is the one that says if `component` is known. A 1.0 component may name a
 * catalog of its own, and the assumed one says nothing of a component that names another, or none.
 */
export function judges(catalog: GenuiCatalog, surface: GenuiSurface, component: GenuiComponent): boolean {
  if (catalog.basis === 'exact' || surface.a2uiVersion !== 'v1.0') return true;
  const named = ownCatalogId(component.props) ?? surface.catalogId;
  return typeof named === 'string' && catalog.ids.includes(named);
}
