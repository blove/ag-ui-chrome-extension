import ts from 'typescript';
import { describe, expect, test } from 'vitest';
import lgReasoningJsonl from '../../test/fixtures/lg-reasoning.agui.jsonl?raw';
// Not exported by the package, so read from its file: this is the function the spec's copy must match.
import { normalizeSdkEvent } from '../../../node_modules/@threadplane/langgraph/src/runtime/fetch-stream.transport.js';
import { TO_STREAM_EVENT_SOURCE, frameOf } from './threadplane-normalizer';

type Frame = { event: string; data: unknown };

/** Runs the embedded source the way a generated spec would, minus the type annotations. */
function compileToStreamEvent(): (frame: Frame) => Record<string, unknown> {
  const { outputText, diagnostics } = ts.transpileModule(TO_STREAM_EVENT_SOURCE, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
    reportDiagnostics: true,
  });
  expect(diagnostics ?? []).toEqual([]);
  return new Function(`${outputText}\nreturn toStreamEvent;`)() as (frame: Frame) => Record<string, unknown>;
}

/**
 * What Threadplane's own transport makes of the frame. It leaves `namespace` out, or undefined,
 * where the spec's copy writes an empty path. Its session reads the three alike.
 */
function reference(frame: Frame): Record<string, unknown> {
  const event = normalizeSdkEvent(frame.event as Parameters<typeof normalizeSdkEvent>[0], frame.data);
  return { ...event, namespace: event.namespace ?? [] };
}

function capturedFrames(jsonl: string): Frame[] {
  return jsonl
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line) as { kind: string; sseEvent?: string; event?: unknown })
    .filter((line) => line.kind === 'event' && line.sseEvent !== undefined)
    .map((line) => ({ event: line.sseEvent as string, data: line.event }));
}

const message = { type: 'AIMessageChunk', id: 'm1', content: 'hi' };

const EDGE_FRAMES: Array<[string, Frame]> = [
  ['namespaced messages tuple', { event: 'messages|research:t1', data: [message, { langgraph_node: 'agent' }] }],
  ['two-segment namespace', { event: 'values|a:1|b:2', data: { messages: [message] } }],
  ['messages/partial array', { event: 'messages/partial', data: [message, { ...message, id: 'm2' }] }],
  ['namespaced messages/complete array', { event: 'messages/complete|sub:1', data: [message] }],
  ['messages tuple whose metadata is not a record', { event: 'messages', data: [message, ['not', 'a', 'record']] }],
  ['messages tuple whose metadata is null', { event: 'messages', data: [message, null] }],
  ['messages array of three', { event: 'messages', data: [message, {}, {}] }],
  ['metadata', { event: 'metadata', data: { run_id: 'r1', attempt: 1 } }],
  ['error', { event: 'error', data: { error: 'ValueError', message: 'boom' } }],
  ['custom scalar', { event: 'custom', data: 'progress 50%' }],
  ['custom number', { event: 'custom|tools:1', data: 42 }],
  ['non-messages array', { event: 'updates', data: [{ agent: {} }] }],
  ['messages-tuple is not the messages family', { event: 'messages-tuple', data: [message, { a: 1 }] }],
  ['state keys type and namespace do not overwrite the event', { event: 'values|sub:1', data: { type: 'state-type', namespace: 'state-ns', x: 1 } }],
  ['state key data is overwritten by the payload', { event: 'values', data: { data: 'inner', y: 2 } }],
  ['state key __proto__', { event: 'values', data: JSON.parse('{"__proto__":{"polluted":true},"z":3}') }],
  ['empty namespace segment', { event: 'values|', data: {} }],
  ['null data', { event: 'values', data: null }],
  ['undefined data', { event: 'end', data: undefined }],
];

describe('TO_STREAM_EVENT_SOURCE (T1)', () => {
  test('maps every captured lg-reasoning frame as Threadplane does', () => {
    const toStreamEvent = compileToStreamEvent();
    const frames = capturedFrames(lgReasoningJsonl);
    expect(frames.length).toBeGreaterThan(1000);
    for (const frame of frames) {
      expect(toStreamEvent(frame)).toStrictEqual(reference(frame));
    }
  });

  test.each(EDGE_FRAMES)('maps %s as Threadplane does', (_name, frame) => {
    expect(compileToStreamEvent()(frame)).toStrictEqual(reference(frame));
  });
});

describe('frameOf', () => {
  test('reads the SSE name and payload of an event line', () => {
    expect(frameOf({ sseEvent: 'values', event: { a: 1 } })).toEqual({ event: 'values', data: { a: 1 } });
  });

  test('an unnamed frame is SSE\'s default event, message', () => {
    expect(frameOf({ event: [1] })).toEqual({ event: 'message', data: [1] });
  });
});
