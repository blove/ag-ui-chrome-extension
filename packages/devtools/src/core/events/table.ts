/**
 * Hand-written wrapper over the generated event table.
 *
 * Everything downstream reads the table through this module so the generated
 * file stays a dumb data blob and lookups are prototype-safe.
 */
import {
  EVENT_TABLE,
  EVENT_TYPES,
  type EventSpec,
  type FieldKind,
  type FieldSpec,
} from './event-table.generated';

export type { EventSpec, FieldKind, FieldSpec };
export { EVENT_TABLE, EVENT_TYPES };

/**
 * Superseded by the REASONING_* family. Decoded normally, flagged as deprecated.
 */
export const DEPRECATED_EVENT_TYPES: ReadonlySet<string> = new Set([
  'THINKING_START',
  'THINKING_END',
  'THINKING_TEXT_MESSAGE_START',
  'THINKING_TEXT_MESSAGE_CONTENT',
  'THINKING_TEXT_MESSAGE_END',
]);

export function getEventSpec(type: string): EventSpec | undefined {
  if (!Object.prototype.hasOwnProperty.call(EVENT_TABLE, type)) return undefined;
  return EVENT_TABLE[type];
}

export function isKnownEventType(type: string): boolean {
  return getEventSpec(type) !== undefined;
}

export function isDeprecatedEventType(type: string): boolean {
  return DEPRECATED_EVENT_TYPES.has(type);
}

/**
 * What an event is about, in the terms the panel colours by. The first four are the waterfall's lanes.
 */
export type EventKind = 'run' | 'message' | 'tool' | 'step' | 'error';

/**
 * Only events the run builder folds into something the waterfall draws. `REASONING_START` and the
 * deprecated `THINKING_*` events look like messages, but the builder makes no message of them, so a
 * kind here would point at a bar that does not exist. `table.test.ts` holds this to the builder.
 */
const EVENT_KIND_BY_TYPE: ReadonlyMap<string, EventKind> = new Map<string, EventKind>([
  ['RUN_STARTED', 'run'],
  ['RUN_FINISHED', 'run'],
  ['RUN_ERROR', 'error'],
  ['TEXT_MESSAGE_START', 'message'],
  ['TEXT_MESSAGE_CONTENT', 'message'],
  ['TEXT_MESSAGE_END', 'message'],
  ['TEXT_MESSAGE_CHUNK', 'message'],
  ['REASONING_MESSAGE_START', 'message'],
  ['REASONING_MESSAGE_CONTENT', 'message'],
  ['REASONING_MESSAGE_END', 'message'],
  ['REASONING_MESSAGE_CHUNK', 'message'],
  ['TOOL_CALL_START', 'tool'],
  ['TOOL_CALL_ARGS', 'tool'],
  ['TOOL_CALL_END', 'tool'],
  ['TOOL_CALL_RESULT', 'tool'],
  ['TOOL_CALL_CHUNK', 'tool'],
  ['STEP_STARTED', 'step'],
  ['STEP_FINISHED', 'step'],
]);

/** The kind of an event type, or undefined for one that belongs to none (state, custom, raw, unknown). */
export function eventKindOf(type: string): EventKind | undefined {
  return EVENT_KIND_BY_TYPE.get(type);
}

export type ChunkKind = 'text' | 'tool' | 'reasoning';

const CHUNK_KIND_BY_TYPE: ReadonlyMap<string, ChunkKind> = new Map<string, ChunkKind>([
  ['TEXT_MESSAGE_CHUNK', 'text'],
  ['TOOL_CALL_CHUNK', 'tool'],
  ['REASONING_MESSAGE_CHUNK', 'reasoning'],
]);

export function chunkKindOf(type: string): ChunkKind | undefined {
  return CHUNK_KIND_BY_TYPE.get(type);
}
