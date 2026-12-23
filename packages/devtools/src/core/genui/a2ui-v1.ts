/**
 * What A2UI 1.0 refuses, as far as the wire alone can tell.
 *
 * v0.9 readers skip what they cannot use. Threadplane's 1.0 reader does the opposite: one bad
 * envelope and the chat shows nothing of the message, so a surface drawn from the envelopes around
 * it would be one the user never saw. The rules here are the ones that hold whatever the app
 * registers, from `libs/a2ui/src/v1/protocol.ts` (`decodeA2ui`) and the engine behind
 * `libs/a2ui/src/v1/index.ts`, at Threadplane 4690ae613. What depends on the app (a catalog or a
 * type it may have registered) is left to the checks, which say `inferred`.
 *
 * Pure and Chrome-free. The input is untrusted: nothing here recurses, and each call is linear in
 * its envelope.
 */

const SURFACE_OPS = ['createSurface', 'updateComponents', 'updateDataModel', 'deleteSurface'] as const;
/** 1.0 also carries function calls. They paint nothing, and Threadplane's chats do not run them. */
const FUNCTION_OPS: readonly string[] = ['callRendererFunction', 'agentFunctionResponse'];
/** `ComponentId` in A2UI 1.0's `common_types.json`: no hyphens, for one, which v0.9 allowed. */
const COMPONENT_ID = /^[\p{XID_Start}_][\p{XID_Continue}]*$/u;

/** The live surfaces of one reader, by id, each with the catalog its components default to. */
export type LiveSurfaces = Map<string, string | undefined>;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export function isV1Envelope(value: unknown): value is Record<string, unknown> {
  return isObject(value) && value.version === '1.0';
}

/** True for a 1.0 envelope that carries a function call or its answer, not a surface operation. */
export function isFunctionEnvelope(envelope: Record<string, unknown>): boolean {
  return FUNCTION_OPS.some((op) => isObject(envelope[op]));
}

/** The catalog a 1.0 component names itself: `@catalogId`, or the older `catalogId`. */
export function ownCatalogId(props: Record<string, unknown>): unknown {
  return props['@catalogId'] ?? props.catalogId;
}

/**
 * Why a 1.0 reader refuses `envelope`, as a phrase, or `undefined` after recording in `live` what it did.
 * `earlier` holds surfaces the same store may already have from before this reader's input.
 */
export function refuseV1(envelope: unknown, live: LiveSurfaces, earlier?: LiveSurfaces): string | undefined {
  if (!isV1Envelope(envelope)) return 'not version 1.0';
  const keys = Object.keys(envelope).filter((key) => key !== 'version');
  if (keys.length === 1 && isFunctionEnvelope(envelope)) return undefined;
  const op = SURFACE_OPS.find((name) => name === keys[0]);
  const body = op === undefined ? undefined : envelope[op];
  if (keys.length !== 1 || op === undefined || !isObject(body)) return 'not one A2UI 1.0 operation';

  const { surfaceId } = body;
  if (typeof surfaceId !== 'string' || surfaceId === '') return `${op} has no surfaceId`;
  if (op === 'deleteSurface') {
    live.delete(surfaceId);
    return undefined;
  }
  if (op === 'createSurface') {
    if (live.has(surfaceId)) return `createSurface: surface "${surfaceId}" already exists`;
    if (body.catalogId !== undefined && typeof body.catalogId !== 'string') return 'createSurface has a catalogId that is not a string';
    const refused = body.components === undefined ? undefined : refuseComponents(op, body.components, surfaceId, body.catalogId);
    if (refused === undefined) live.set(surfaceId, body.catalogId);
    return refused;
  }
  const known = live.has(surfaceId) ? live : earlier?.has(surfaceId) ? earlier : undefined;
  if (known === undefined) return `${op} for surface "${surfaceId}" has no createSurface before it in this capture`;
  if (op === 'updateComponents') return refuseComponents(op, body.components, surfaceId, known.get(surfaceId));
  return Object.hasOwn(body, 'value') ? undefined : 'updateDataModel has no value';
}

function refuseComponents(op: string, components: unknown, surfaceId: string, defaultCatalog: string | undefined): string | undefined {
  if (!Array.isArray(components) || components.length === 0) return `${op}: components is not a list with something in it`;
  const seen = new Set<string>();
  for (const [index, item] of components.entries()) {
    const component: unknown = item;
    if (
      !isObject(component) ||
      typeof component.id !== 'string' ||
      !COMPONENT_ID.test(component.id) ||
      typeof component.component !== 'string' ||
      component.component === ''
    ) {
      return `${op}: component ${String(index + 1)} has no valid id or type`;
    }
    const { id } = component;
    if (seen.has(id)) return `${op}: component id "${id}" is sent twice`;
    seen.add(id);
    const own = ownCatalogId(component);
    if (own !== undefined && typeof own !== 'string') return `${op}: component "${id}" has a catalog id that is not a string`;
    if ((own ?? defaultCatalog ?? '') === '') return `${op}: component "${id}" names no catalog, and neither does surface "${surfaceId}"`;
  }
  return undefined;
}
