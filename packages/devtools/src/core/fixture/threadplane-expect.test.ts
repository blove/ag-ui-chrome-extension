import { MockAgentTransport, createSession, type StreamEvent } from '@threadplane/langgraph';
import ts from 'typescript';
import { describe, expect, test } from 'vitest';
import lgReasoningJsonl from '../../test/fixtures/lg-reasoning.agui.jsonl?raw';
import lgReasoningCanonical from '../../test/fixtures/lg-reasoning.canonical.txt?raw';
import lgSubgraphJsonl from '../../test/fixtures/lg-subgraph.agui.jsonl?raw';
import { aiChunk } from '../../test/langgraph-capture';
import { decodeJsonl } from '../jsonl/codec';
import { expectationsFor, type ThreadplaneExpectations } from './threadplane-expect';
import { TO_STREAM_EVENT_SOURCE, frameOf, type ThreadplaneFrame } from './threadplane-normalizer';

/*
 * Each case states what the export asserts, then replays the same frames through the published
 * `@threadplane/langgraph` and holds the assertion against what its session really shows.
 */

const toStreamEvent = new Function(
  `${ts.transpileModule(TO_STREAM_EVENT_SOURCE, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText}\nreturn toStreamEvent;`,
)() as (frame: ThreadplaneFrame) => StreamEvent;

async function shownBy(frames: readonly ThreadplaneFrame[]) {
  const transport = new MockAgentTransport();
  const session = createSession({ assistantId: 'agent', transport });
  try {
    const submitted = session.submit(null);
    await transport.emit(frames.map(toStreamEvent));
    await transport.close();
    const outcome = await submitted;
    return { outcome, ...session.getSnapshot() };
  } finally {
    await session.dispose();
  }
}

async function expectShown(frames: readonly ThreadplaneFrame[], expected: ThreadplaneExpectations): Promise<void> {
  expect(expectationsFor(frames)).toEqual(expected);
  const shown = await shownBy(frames);
  if (expected.outcome !== undefined) expect(shown.outcome).toBe(expected.outcome);
  if (expected.outcome === 'paused') expect(shown.interrupts).not.toHaveLength(0);
  if (expected.answer !== undefined) {
    expect(shown.messages.find((message) => message.id === expected.answer?.id)?.content).toBe(expected.answer.text);
  }
  if (expected.toolCallNames !== undefined) {
    expect(shown.toolCalls.map((call) => call.name)).toEqual(expect.arrayContaining([...expected.toolCallNames]));
  }
}

const human = { type: 'human', id: 'h1', content: 'hi' };
const ai = (id: string, content: unknown, extra: Record<string, unknown> = {}) => ({ type: 'ai', id, content, ...extra });
const values = (data: unknown, event = 'values'): ThreadplaneFrame => ({ event, data });
const tool = (name: string, id: string, args: unknown = {}) => ({ name, id, args });
const question = [{ value: 'approve?', id: 'i1' }];
const boom = { error: 'ValueError', message: 'boom' };

const CASES: Record<string, [ThreadplaneFrame[], ThreadplaneExpectations]> = {
  'a run that ends on its final state succeeds, with its answer': [
    [values({ messages: [human] }), aiChunk('a1', 'Hel'), aiChunk('a1', 'lo'), values({ messages: [human, ai('a1', 'Hello')] })],
    { outcome: 'success', answer: { id: 'a1', text: 'Hello' } },
  ],
  'a stream cut off in the middle of an answer is interrupted, with what had arrived': [
    [values({ messages: [human] }), aiChunk('a1', 'Hel'), aiChunk('a1', 'l')],
    { outcome: 'interrupted', answer: { id: 'a1', text: 'Hell' } },
  ],
  'a stream with no state at all is interrupted': [[{ event: 'metadata', data: { run_id: 'r1' } }], { outcome: 'interrupted' }],
  'a state that carries an interrupt pauses the run': [
    [values({ messages: [human] }), values({ messages: [human, ai('a1', 'Ok')], __interrupt__: question })],
    { outcome: 'paused', answer: { id: 'a1', text: 'Ok' } },
  ],
  'an update that carries an interrupt pauses it too': [
    [aiChunk('a1', 'Ok'), values({ __interrupt__: question }, 'updates')],
    { outcome: 'paused' },
  ],
  'an empty interrupt list is a static breakpoint': [[values({ messages: [human], __interrupt__: [] })], { outcome: 'paused' }],
  'an error frame fails the run, whatever came before it': [
    [values({ messages: [human, ai('a1', 'x')] }), { event: 'error', data: boom }],
    { outcome: 'error' },
  ],
  'an error inside a child graph does not': [
    [values({ messages: [human, ai('a1', 'x')] }), { event: 'error|sub:1', data: boom }],
    { outcome: 'success', answer: { id: 'a1', text: 'x' } },
  ],
  'child graph messages and state are not the root run’s': [
    [
      { ...aiChunk('s1', 'Sub text'), event: 'messages|research:t1' },
      values({ messages: [human, ai('a1', 'Root answer')] }),
      { ...aiChunk('s2', 'Later sub text'), event: 'messages|research:t1' },
      values({ __interrupt__: question }, 'values|research:t1'),
    ],
    { outcome: 'success', answer: { id: 'a1', text: 'Root answer' } },
  ],
  'tool calls come from the final state': [
    [
      values({
        messages: [
          human,
          ai('a1', '', { tool_calls: [tool('lookup', 'c1'), tool('fetch', 'c2')] }),
          { type: 'tool', id: 't1', tool_call_id: 'c1', content: 'r' },
          ai('a2', 'Done'),
        ],
      }),
    ],
    { outcome: 'success', answer: { id: 'a2', text: 'Done' }, toolCallNames: ['lookup', 'fetch'] },
  ],
  'a cut-off OpenAI response claims no answer: its later chunks can be shown under an earlier id': [
    [
      aiChunk('resp_1', '', { response_metadata: { model_provider: 'openai', id: 'resp_1' } }),
      values({ messages: [human] }),
      aiChunk('lc_run--x', 'Hel', { response_metadata: { model_provider: 'openai' } }),
    ],
    { outcome: 'interrupted' },
  ],
  'state keys named like event fields do not change the event': [
    [values({ type: 'other', namespace: ['x'], messages: [human, ai('a1', 'x')] })],
    { outcome: 'success', answer: { id: 'a1', text: 'x' } },
  ],
  'an answer in content blocks is their text': [
    [values({ messages: [ai('a1', [{ type: 'reasoning', text: 'hm' }, { type: 'text', text: 'Hel' }, { type: 'text', text: 'lo' }])] })],
    { outcome: 'success', answer: { id: 'a1', text: 'Hello' } },
  ],
};

describe('expectationsFor (T4), held against a real Threadplane session', () => {
  test.each(Object.entries(CASES))('%s', (_name, [frames, expected]) => expectShown(frames, expected));

  test.each([
    ['a late chunk of a message the state already holds', [values({ messages: [human, ai('a1', 'x')] }), aiChunk('a1', 'y')]],
    ['two messages streaming after the last state', [values({ messages: [human] }), aiChunk('a1', 'x'), aiChunk('a2', 'y')]],
    ['a tool call whose arguments changed between states', [
      values({ messages: [ai('a1', '', { tool_calls: [tool('f', 'c1', { a: 1 })] })] }),
      values({ messages: [ai('a1', '', { tool_calls: [tool('f', 'c1', { a: 2 })] })] }),
    ]],
    ['a state that is not an object', [values(null)]],
    ['a stream mode it does not follow', [{ event: 'checkpoints', data: { values: { messages: [human] } } }]],
  ] as [string, ThreadplaneFrame[]][])('asserts nothing about %s', (_name, frames) => {
    expect(expectationsFor(frames)).toEqual({});
  });

  test('asserts no answer it cannot name or read', () => {
    expect(expectationsFor([values({ messages: [{ type: 'ai', content: 'no id' }] })])).toEqual({ outcome: 'success' });
    expect(expectationsFor([values({ messages: [ai('a1', [{ type: 'hologram' }])] })])).toEqual({ outcome: 'success' });
    expect(expectationsFor([values({ messages: [null, 'x', 3] })])).toEqual({ outcome: 'success' });
  });

  test.each([
    ['lg-reasoning', lgReasoningJsonl, lgReasoningCanonical],
    // Its final state holds no messages, so no state confirms the answer it streamed.
    ['lg-subgraph', lgSubgraphJsonl, undefined],
  ])('the recorded %s run succeeds', async (_name, jsonl, answer) => {
    const frames = decodeJsonl(jsonl).lines.flatMap((line) => (line.kind === 'event' ? [frameOf(line)] : []));
    const expected = expectationsFor(frames);
    expect(expected.outcome).toBe('success');
    expect(expected.answer?.text).toBe(answer);
    await expectShown(frames, expected);
  });
});
