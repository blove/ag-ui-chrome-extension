import { EventType } from '@ag-ui/core';
import { describe, expect, it } from 'vitest';

import {
  AG_UI_SIGNALS_V2,
  isThreadplaneReport,
  MAX_EVENT_TYPE_LENGTH,
  type ThreadplaneDevtoolsReport,
} from './report';

/**
 * Every report shape Threadplane's devtools hook is known to emit must validate here.
 *
 * The `[eventType, wrote]` lists below are copied from Threadplane's own tests on the hook's PR
 * (cacheplane/threadplane#1203): `libs/langgraph/src/lib/devtools.spec.ts`,
 * `libs/ag-ui/src/lib/devtools.spec.ts` and `libs/chat/src/lib/devtools/devtools-emitter.spec.ts`
 * — i.e. what the real instrumentation writes, not what this repo assumes it writes. A list that
 * changes there and fails here is the drift this file exists to catch: the extension would drop
 * the report silently, and the Signals tab would just look empty.
 *
 * The other fields follow the emitter (`devtools-emitter.ts`): `agent` is `crypto.randomUUID()`,
 * or `agent-<n>-<8 base36>` where that is missing; `seq` counts from 1 per agent; `tMs` is
 * `performance.now()` (or `Date.now()` without one); `eventType` is cut to 128 characters.
 */
type Shape = readonly [eventType: string, wrote: readonly string[]];

const LANGGRAPH: readonly Shape[] = [
  // Per stream event (MockAgentTransport).
  ['messages', ['messages', 'messageMetadata', 'subagents', 'toolCalls']],
  ['values', ['values', 'messages', 'subagents', 'toolCalls']],
  ['updates', ['values']],
  ['custom', ['custom']],
  ['error', ['subagents', 'error', 'status']],
  ['values', ['values']],
  // Run bracketing — note `run:end` twice in a row, one report per settle step.
  ['run:start', ['status', 'error', 'custom', 'toolProgress', 'messages']],
  ['run:end', ['subagents']],
  ['run:end', ['status']],
  // User actions outside a stream.
  ['branch', ['branch']],
  [
    'reset',
    [
      'status', 'error', 'values', 'messages', 'history', 'interrupt', 'interrupts', 'toolProgress',
      'toolCalls', 'messageMetadata', 'subagents', 'queue', 'custom', 'isThreadLoading',
    ],
  ],
  ['submit', ['error']],
  // History refresh.
  ['history', ['isThreadLoading']],
  ['history', ['history', 'messages', 'values', 'toolCalls']],
  // A nested bracket joins its outer report.
  ['values', ['values', 'queue', 'messages']],
  // Not from those tests: event NAMES the bridge handles (`processEvent`), with a representative
  // name list, because what is under test here is the eventType. `StreamEvent.type` is the SDK's
  // SSE event name verbatim, so subgraph events keep their namespace (`messages|research:t1`).
  ['messages|research:t1', ['subagents', 'messageMetadata']],
  ['messages/partial', ['messages']],
  ['messages/complete', ['messages']],
  ['values|research:t1', ['subagents']],
  ['updates|tools:call_abc123', ['values']],
  ['checkpoints', ['history']],
  ['tasks', ['subagents']],
  ['metadata', ['status']],
];

const AG_UI: readonly Shape[] = [
  ['submit', ['messages']],
  ['RUN_STARTED', ['status', 'isLoading', 'error', 'interrupt', 'customEvents', 'activities']],
  ['TEXT_MESSAGE_START', ['messages']],
  ['TEXT_MESSAGE_CONTENT', ['messages']],
  ['STATE_SNAPSHOT', ['state', 'messages']],
  ['STATE_DELTA', ['state', 'messages']],
  ['TOOL_CALL_START', ['toolCalls', 'messages']],
  ['TOOL_CALL_ARGS', ['toolCalls']],
  ['TOOL_CALL_END', ['toolCalls']],
  ['CUSTOM', ['customEvents']],
  ['RUN_FINISHED', ['messages', 'status', 'isLoading', 'interruptSession', 'interrupt']],
  ['RUN_ERROR', ['messages', 'status', 'isLoading', 'error', 'state']],
  ['run:end', ['state', 'messages', 'status', 'isLoading', 'error']],
  // The emitter's own tests.
  ['RUN_STARTED', ['status', 'isLoading', 'error']],
  ['STATE_DELTA', ['state']],
];

/**
 * What an AG-UI session reports, as `v: 2`. The 0.3 store above is gone: a session names the
 * snapshot fields that changed, in the fixed order of `REPORTED`, not in write order.
 *
 * Copied from the reports real sessions dispatched on `window`, with the factory
 * `ɵcreateDevelopmentTools` (`libs/angular/src/devtools/development-tools.ts`) passed to
 * `createSession` (`libs/ag-ui/src/runtime/create-session.ts`) and each run's events served by a
 * fake `fetch`; threadplane commit 4690ae613. The names and their order are `REPORTED` in
 * `libs/ag-ui/src/runtime/session-instruments.ts` and `AG_UI_DEVTOOLS_SIGNALS` in
 * `libs/angular/src/devtools/devtools-emitter.ts`. An event that changed no field has no report,
 * so most runs show no RUN_STARTED, TEXT_MESSAGE_START or CUSTOM.
 */
const AG_UI_V2: readonly Shape[] = [
  // A text answer with a tool call the server ran.
  ['run:start', ['messages', 'status']],
  ['TEXT_MESSAGE_CONTENT', ['messages']],
  ['TOOL_CALL_ARGS', ['messages', 'toolCalls']],
  ['TOOL_CALL_RESULT', ['messages', 'toolCalls']],
  ['run:end', ['status']],
  // State, the plan and the decisions read from it, and a run that reported its usage.
  ['run:start', ['messages', 'status', 'state']],
  ['STATE_SNAPSHOT', ['state']],
  ['STATE_DELTA', ['state', 'plan']],
  ['STATE_DELTA', ['state', 'decisions']],
  ['MESSAGES_SNAPSHOT', ['messages']],
  ['run:end', ['messages', 'status', 'usage']],
  // A run that paused, and the run that answered it.
  ['RUN_FINISHED', ['interrupts', 'decision', 'inputBlocked']],
  ['run:end', ['status']],
  ['run:start', ['status', 'interrupts', 'decision']],
  ['run:end', ['messages', 'status', 'decision', 'inputBlocked']],
  // Subagents, reasoning, and a failed run.
  ['SUBAGENT_STARTED', ['subagents']],
  ['TEXT_MESSAGE_CONTENT', ['subagents']],
  ['SUBAGENT_FINISHED', ['subagents']],
  ['REASONING_MESSAGE_CONTENT', ['messages']],
  ['REASONING_MESSAGE_END', ['messages']],
  ['run:end', ['status', 'error']],
  // Client tools: a session that runs them itself, then one whose application settles the call.
  ['run:start', ['messages', 'status', 'clientTools']],
  ['RUN_STARTED', ['clientTools']],
  ['TOOL_CALL_ARGS', ['messages', 'toolCalls', 'clientTools']],
  ['RUN_FINISHED', ['messages', 'toolCalls', 'clientTools']],
  ['run:end', ['messages', 'status', 'toolCalls', 'clientTools']],
  ['client-tool:result', ['messages', 'toolCalls']],
  // Restoring a saved thread, with and without anything saved.
  ['history', ['messages', 'state', 'plan', 'inputBlocked']],
  ['reset', ['inputBlocked']],
];

function reportsOf(
  adapter: ThreadplaneDevtoolsReport['adapter'],
  agent: string,
  shapes: readonly Shape[],
  v: ThreadplaneDevtoolsReport['v'] = 1,
) {
  return shapes.map(
    ([eventType, wrote], index): ThreadplaneDevtoolsReport => ({
      v,
      agent,
      adapter,
      seq: index + 1,
      eventType,
      wrote: [...wrote],
      // A fractional `performance.now()` reading.
      tMs: 1234.567 + index * 0.1,
    }),
  );
}

describe('Threadplane-shaped reports (cacheplane/threadplane#1203)', () => {
  it('validates every LangGraph report Threadplane’s tests show it emitting', () => {
    for (const report of reportsOf('langgraph', '3b241101-e2bb-4255-8caf-4136c566a962', LANGGRAPH)) {
      expect(isThreadplaneReport(report), JSON.stringify(report)).toBe(true);
    }
  });

  it('validates every AG-UI report Threadplane’s tests show it emitting', () => {
    for (const report of reportsOf('ag-ui', '3b241101-e2bb-4255-8caf-4136c566a962', AG_UI)) {
      expect(isThreadplaneReport(report), JSON.stringify(report)).toBe(true);
    }
  });

  it('validates every v2 AG-UI report a Threadplane session was seen dispatching', () => {
    for (const report of reportsOf('ag-ui', '3b241101-e2bb-4255-8caf-4136c566a962', AG_UI_V2, 2)) {
      expect(isThreadplaneReport(report), JSON.stringify(report)).toBe(true);
    }
    // Between them they name the whole list, so a name dropped from it cannot pass unnoticed.
    expect(new Set(AG_UI_V2.flatMap(([, wrote]) => wrote))).toEqual(new Set(AG_UI_SIGNALS_V2));
  });

  it('validates every AG-UI protocol event type as an eventType', () => {
    for (const type of Object.values(EventType)) {
      const [report] = reportsOf('ag-ui', 'a', [[type, ['messages']]]);
      expect(isThreadplaneReport(report), type).toBe(true);
    }
  });

  it('validates the fallback agent id and a Date.now() clock', () => {
    const [report] = reportsOf('ag-ui', 'agent-12-k3j9x0qz', [['submit', ['messages']]]);
    expect(isThreadplaneReport({ ...report, tMs: 1_790_000_000_000 })).toBe(true);
  });

  it('validates an eventType the emitter cut to 128 characters', () => {
    const cut = `messages|${'subgraph:'.repeat(40)}`.slice(0, MAX_EVENT_TYPE_LENGTH);
    const [report] = reportsOf('langgraph', 'a', [[cut, ['messages']]]);
    expect(isThreadplaneReport(report)).toBe(true);
  });

  it('validates the reset report, the largest Threadplane writes (14 names)', () => {
    const reset = LANGGRAPH.find(([type]) => type === 'reset');
    expect(reset?.[1]).toHaveLength(14);
  });
});
