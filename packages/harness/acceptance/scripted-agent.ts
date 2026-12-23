/**
 * The AG-UI agent the Angular and the React page both run once on each of two threads, so one
 * `EXPECTED` list in `threadplane.ts` holds for both.
 *
 * The event types are plain strings. `EventType` would have to come from `@ag-ui/client`, and a
 * page's own import of that resolves to this package's copy, not the checkout's.
 *
 * Not in `tsconfig.json`'s include: `@threadplane/*` resolves only through the bundler's aliases.
 */
import { FakeAgent } from '@threadplane/ag-ui';

const EVENTS = [
  { type: 'TEXT_MESSAGE_START', messageId: 'm1', role: 'assistant' },
  { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm1', delta: 'Hel' },
  { type: 'TEXT_MESSAGE_END', messageId: 'm1' },
  { type: 'STATE_SNAPSHOT', snapshot: { count: 1 } },
  { type: 'STATE_DELTA', delta: [{ op: 'replace', path: '/count', value: 2 }] },
  { type: 'TOOL_CALL_START', toolCallId: 't1', toolCallName: 'search', parentMessageId: 'm1' },
  { type: 'TOOL_CALL_ARGS', toolCallId: 't1', delta: '{"q":"x"}' },
  { type: 'TOOL_CALL_END', toolCallId: 't1' },
  { type: 'CUSTOM', name: 'progress', value: { step: 1 } },
];

/** An agent that streams `EVENTS` on every run, and adds each run's thread to `servedThreads`. */
export function scriptedAgent(servedThreads: (string | null)[]): FakeAgent {
  class RecordingAgent extends FakeAgent {
    override run(input: Parameters<FakeAgent['run']>[0]): ReturnType<FakeAgent['run']> {
      servedThreads.push(input.threadId);
      return super.run(input);
    }
  }
  return new RecordingAgent({ delayMs: 0, script: [{ when: 'initial', events: EVENTS as never }] });
}
