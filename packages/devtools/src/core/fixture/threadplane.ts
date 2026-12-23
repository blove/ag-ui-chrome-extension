import type { JsonlHeader, JsonlLine, JsonlRequest } from '../jsonl/codec';
import { dialectsOfLines } from '../normalizer/dialect';
import { commentSafe } from './comment-safe';
import { testLiteralOf } from './literal';
import { redactionNote } from './redaction-note';
import { expectationsFor, type ThreadplaneExpectations } from './threadplane-expect';
import { frameOf, TO_STREAM_EVENT_SOURCE, type ThreadplaneFrame } from './threadplane-normalizer';

/** The first release whose sessions run without a framework (`createSession`). */
const THREADPLANE_FLOOR = '0.4';

/** A run of many thousand frames can take longer to replay than Vitest's default of 5 seconds. */
const TIMEOUT_MS = 60_000;

export interface ThreadplaneSpecOptions {
  /** The spec's own filename, stamped into its header so it can be traced back to the capture. */
  readonly filename: string;
}

/** One LangGraph connection of the export, as its replay needs it. */
interface Connection {
  readonly connId: string;
  readonly request: JsonlRequest | undefined;
  readonly frames: ThreadplaneFrame[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function headerOf(lines: readonly JsonlLine[]): JsonlHeader | null {
  const first = lines[0];
  return first !== undefined && first.kind === 'header' ? first : null;
}

/** LangGraph connections in first-appearance order, each with its first request line and its frames (T2). */
function langGraphConnections(lines: readonly JsonlLine[]): Connection[] {
  const dialects = dialectsOfLines(lines);
  const byId = new Map<string, { request: JsonlRequest | undefined; frames: ThreadplaneFrame[] }>();
  for (const line of lines) {
    if (line.kind !== 'request' && line.kind !== 'event') continue;
    if (dialects.get(line.connId) !== 'langgraph') continue;
    let connection = byId.get(line.connId);
    if (connection === undefined) {
      connection = { request: undefined, frames: [] };
      byId.set(line.connId, connection);
    }
    if (line.kind === 'request') connection.request ??= line;
    else connection.frames.push(frameOf(line));
  }
  return [...byId].map(([connId, connection]) => ({ connId, ...connection }));
}

/** The run a connection streamed: its `metadata` frame's `run_id`, else the run in a join URL. */
function runIdOf(connection: Connection): string {
  for (const frame of connection.frames) {
    if (frame.event === 'metadata' && isRecord(frame.data) && typeof frame.data['run_id'] === 'string') {
      return frame.data['run_id'];
    }
  }
  return /\/runs\/([^/]+)\/(?:stream|join)/.exec(connection.request?.url ?? '')?.[1] ?? 'unknown';
}

/** The generated assertions (T4): what `expectationsFor` read, and nothing for an absent field. */
function assertionsOf({ outcome, answer, toolCallNames }: ThreadplaneExpectations): string[] {
  const out: string[] = [];
  if (outcome === 'interrupted') {
    out.push('// The capture ends with no final state, so a session takes the run to have been cut off.');
  }
  if (outcome !== undefined) out.push(`expect(outcome).toBe(${testLiteralOf(outcome)});`);
  if (outcome === 'paused') out.push('expect(snapshot.interrupts).not.toHaveLength(0);');
  if (answer !== undefined) {
    out.push(
      `expect(snapshot.messages.find((message) => message.id === ${testLiteralOf(answer.id)})?.content).toBe(${testLiteralOf(answer.text)});`,
    );
  }
  if (toolCallNames !== undefined) {
    out.push(`expect(snapshot.toolCalls.map((call) => call.name)).toEqual(expect.arrayContaining([${toolCallNames.map(testLiteralOf).join(', ')}]));`);
  }
  // A capture that states none of them still has to replay without throwing.
  return out.length > 0 ? out : ['expect(outcome).toBeDefined();'];
}

const REPLAY_SOURCE = `/** Plays one captured connection through a real LangGraph session, and reads what it shows. */
async function replay(assistantId: string, frames: CapturedFrame[]) {
  const transport = new MockAgentTransport();
  const session = createSession({ assistantId, transport });
  try {
    // \`null\` adds no user message: the captured frames already carry the conversation.
    const submitted = session.submit(null);
    await transport.emit(frames.map(toStreamEvent));
    await transport.close();
    const outcome = await submitted;
    return { outcome, snapshot: session.getSnapshot() };
  } finally {
    await session.dispose();
  }
}
`;

/**
 * The frames as an array literal whose every element is cast to `CapturedFrame`. Without the
 * casts TypeScript infers the literal's type as the union of every frame's shape before checking
 * it against the annotation, and a real capture's thousand-odd frames exceed what it will
 * represent (TS2590) — the spec would run under Vitest but fail a type check.
 */
function framesLiteral(frames: readonly ThreadplaneFrame[]): string {
  if (frames.length === 0) return '[]';
  const elements = frames.map((frame) => `${indent(testLiteralOf(frame), '  ')} as CapturedFrame`);
  return `[\n${elements.join(',\n')}\n]`;
}

function indent(text: string, by: string): string {
  return text
    .split('\n')
    .map((line) => (line === '' ? line : by + line))
    .join('\n');
}

/**
 * A ready-to-run spec that replays every LangGraph connection of an export through a
 * `@threadplane/langgraph` session on `MockAgentTransport` (T1–T5), or `null` when the export
 * holds none. The session needs no framework, so the spec runs in an Angular or a React app.
 *
 * `lines` are the export's lines — already redacted per the chosen groups — so the spec's frames
 * and assertions come from the same redacted values and the spec still passes (T5).
 * The output is a pure function of its inputs: the same export always yields the same text.
 */
export function toThreadplaneSpec(lines: readonly JsonlLine[], options: ThreadplaneSpecOptions): string | null {
  const connections = langGraphConnections(lines);
  if (connections.length === 0) return null;
  const header = headerOf(lines);

  const constants: string[] = [];
  const cases: string[] = [];

  connections.forEach((connection, i) => {
    const framesName = `frames_${String(i + 1)}`;
    const body = connection.request?.input;
    const assistantId = isRecord(body) && typeof body['assistant_id'] === 'string' ? body['assistant_id'] : 'agent';
    const origin = connection.request === undefined ? 'no request line was captured' : commentSafe(`${connection.request.method} ${connection.request.url}`);

    constants.push(`// Connection ${commentSafe(connection.connId)}: ${origin}.`);
    if (body !== undefined && body !== null) constants.push(`// Request, not replayed: ${commentSafe(JSON.stringify(body))}`);
    constants.push(`const ${framesName}: CapturedFrame[] = ${framesLiteral(connection.frames)};`);
    constants.push('');

    const asserted = assertionsOf(expectationsFor(connection.frames));
    const read = asserted.some((line) => line.includes('snapshot.')) ? 'outcome, snapshot' : 'outcome';
    const statements = [`const { ${read} } = await replay(${testLiteralOf(assistantId)}, ${framesName});`, '', ...asserted];
    cases.push(
      `  it(${testLiteralOf(`replays connection ${connection.connId} (run ${runIdOf(connection)})`)}, async () => {\n` +
        `${indent(statements.join('\n'), '    ')}\n  }, ${String(TIMEOUT_MS)});`,
    );
  });

  return `/**
 * Threadplane replay test, generated by AG-UI DevTools from a LangGraph Platform capture.
 *
 * Source: ${commentSafe(options.filename)}
 * Origin: ${commentSafe(header?.url ?? 'unknown')}
 * Captured: ${commentSafe(header?.capturedAt ?? 'unknown')}
 *
 * ${commentSafe(redactionNote(header))}
 *
 * Runs with Vitest in any app that has @threadplane/langgraph ${THREADPLANE_FLOOR} or later, Angular or React.
 * Each \`it\` replays one captured connection, frame for frame, through a real session. These
 * assertions are what the capture shows — change them to the behaviour you want, and the test
 * fails until it's fixed.
 */
import { describe, expect, it } from 'vitest';
import { MockAgentTransport, createSession, type StreamEvent } from '@threadplane/langgraph';

/** One captured SSE frame: its \`event:\` name and parsed payload, exactly as recorded. */
type CapturedFrame = { event: string; data: unknown };

${TO_STREAM_EVENT_SOURCE}
${REPLAY_SOURCE}
${constants.join('\n')}
describe(${testLiteralOf(`AG-UI DevTools capture replay: ${options.filename}`)}, () => {
${cases.join('\n\n')}
});
`;
}
