/**
 * Browser entry for the Threadplane acceptance check — bundled by `threadplane.ts` against a REAL
 * Threadplane build (`dist/libs/{angular,ag-ui,langgraph,core}`), never against this repo.
 *
 * Every agent here is written as Threadplane's docs tell an app to write one: `provideAgent` with an
 * async `createSession` that spreads the context it is given. Nothing on this page mentions the
 * development tools, because an app does not either: the spread is what carries them, in Angular's
 * default development mode, and that is what this check has to prove.
 *
 * It runs one AG-UI agent (over a `FakeAgent`) and one LangGraph agent (over a
 * `MockAgentTransport`). Each runs once on one thread, switches to another and runs again, which
 * replaces the session under the agent. Every `threadplane:devtools` report the libraries dispatch
 * is collected by this page's own listener, so the node side can compare what was dispatched with
 * what the extension's worker holds.
 *
 * Then, for the run simulator (§14.4), it builds two more agents on REAL network transports — a
 * LangGraph session on `apiUrl` and an AG-UI session on `url` — both pointed at this page's own
 * server under `/langgraph` and `/agui`, which answer nothing useful. The node side drives them
 * through `window.__TP_SIM__`: a scripted run must reach the app without a single request to either
 * path. They start with no thread, as a new conversation does.
 *
 * Not in `tsconfig.json`'s include: `@threadplane/*` resolves only through the bundler's aliases.
 */
import { runInInjectionContext, type Provider } from '@angular/core';
import { createApplication } from '@angular/platform-browser';
import { EventType, type BaseEvent } from '@ag-ui/client';
import { FakeAgent, createSession as createAgUiSession, type Session } from '@threadplane/ag-ui';
import { createAgentRef, injectAgent, provideAgent, type Agent, type AgentRef, type AgentSessionLike } from '@threadplane/angular';
import { MockAgentTransport, createSession as createLangGraphSession, type LangGraphSession } from '@threadplane/langgraph';

import { finish, recordReports, simDriver, until, type SimAdapter, type SimTarget } from './page-support';

const w = recordReports();

const AG_UI = createAgentRef<Session>('ag-ui');
const LANGGRAPH = createAgentRef<LangGraphSession>('langgraph');

async function agentFrom<T extends AgentSessionLike>(ref: AgentRef<T>, providers: Provider[]): Promise<Agent<T>> {
  const app = await createApplication({ providers });
  return runInInjectionContext(app.injector, () => injectAgent(ref));
}

/** Moves `agent` to `to` and waits until the session for it has replaced the old one. */
async function switchThread(
  adapter: SimAdapter,
  agent: Pick<Agent, 'threadId' | 'switchThread' | 'sessionEpoch' | 'isThreadLoading'>,
  to: string,
  servedThreads: (string | null)[],
): Promise<void> {
  const epoch = agent.sessionEpoch();
  w.__TP_SWITCHES__.push({ adapter, from: agent.threadId(), to, reportsBefore: w.__TP_REPORTS__.length, servedThreads });
  agent.switchThread(to);
  await until(`${adapter} to reach ${to}`, () => agent.sessionEpoch() === epoch + 1 && !agent.isThreadLoading());
}

async function runAgUi(): Promise<void> {
  const events = [
    { type: EventType.TEXT_MESSAGE_START, messageId: 'm1', role: 'assistant' },
    { type: EventType.TEXT_MESSAGE_CONTENT, messageId: 'm1', delta: 'Hel' },
    { type: EventType.TEXT_MESSAGE_END, messageId: 'm1' },
    { type: EventType.STATE_SNAPSHOT, snapshot: { count: 1 } },
    { type: EventType.STATE_DELTA, delta: [{ op: 'replace', path: '/count', value: 2 }] },
    { type: EventType.TOOL_CALL_START, toolCallId: 't1', toolCallName: 'search', parentMessageId: 'm1' },
    { type: EventType.TOOL_CALL_ARGS, toolCallId: 't1', delta: '{"q":"x"}' },
    { type: EventType.TOOL_CALL_END, toolCallId: 't1' },
    { type: EventType.CUSTOM, name: 'progress', value: { step: 1 } },
  ] as BaseEvent[];
  const servedThreads: (string | null)[] = [];
  class RecordingAgent extends FakeAgent {
    override run(input: Parameters<FakeAgent['run']>[0]): ReturnType<FakeAgent['run']> {
      servedThreads.push(input.threadId);
      return super.run(input);
    }
  }
  const agent = await agentFrom(AG_UI, provideAgent(AG_UI, {
    threadId: 'ag-ui-thread-1',
    createSession: async (context) =>
      createAgUiSession({
        ...context,
        agent: new RecordingAgent({ delayMs: 0, script: [{ when: 'initial', events }] }),
      }),
  }));
  await agent.submit({ message: 'hi' });
  await switchThread('ag-ui', agent, 'ag-ui-thread-2', servedThreads);
  await agent.submit({ message: 'hi again' });
}

async function runLangGraph(): Promise<void> {
  const transport = new MockAgentTransport();
  const servedThreads: (string | null)[] = [];
  const agent = await agentFrom(LANGGRAPH, provideAgent(LANGGRAPH, {
    threadId: 'langgraph-thread-1',
    createSession: async (context) => createLangGraphSession({ ...context, assistantId: 'test', transport }),
  }));
  const run = async (text: string): Promise<void> => {
    // The session reads the thread's saved history first; a run waits for nothing after that.
    await until('the thread to load', () => !agent.isThreadLoading());
    const outcome = agent.submit({ message: text });
    await until('the run to open', () => transport.isStreaming());
    servedThreads.push(transport.streams.at(-1)?.threadId ?? null);
    await transport.emit([
      {
        type: 'messages',
        messages: [{ id: 'ai-1', type: 'ai', content: 'hel' }],
        messageMetadata: { langgraph_node: 'model' },
      },
    ] as never);
    await transport.emit([{ type: 'custom', data: { name: 'progress', data: { step: 1 } } }] as never);
    await transport.emit([{ type: 'updates', data: { model: { topic: 'greeting' } } }] as never);
    await transport.emit([
      {
        type: 'values',
        data: {
          messages: [
            { id: 'h-1', type: 'human', content: text },
            { id: 'ai-1', type: 'ai', content: 'hello' },
          ],
          topic: 'greeting',
        },
      },
    ] as never);
    await transport.close();
    const settled = await outcome;
    if (settled !== 'success') throw new Error(`the LangGraph run settled ${settled}: ${agent.error()?.message ?? ''}`);
  };
  await run('hi');
  await switchThread('langgraph', agent, 'langgraph-thread-2', servedThreads);
  await run('hi again');
}

/** The simulator phase's agents, on real network transports aimed at this page's own server. */
async function simulatorAgents(): Promise<void> {
  const langgraph = await agentFrom(LANGGRAPH, provideAgent(LANGGRAPH, {
    createSession: async (context) =>
      createLangGraphSession({ ...context, assistantId: 'sim', apiUrl: `${location.origin}/langgraph` }),
  }));
  const agUi = await agentFrom(AG_UI, provideAgent(AG_UI, {
    createSession: async (context) => createAgUiSession({ ...context, url: `${location.origin}/agui` }),
  }));
  const target = (agent: typeof langgraph | typeof agUi): SimTarget => ({
    submit: (message) => agent.submit({ message }),
    resume: (responses) => agent.resume(responses as Parameters<typeof agent.resume>[0]),
    read: () => ({
      status: agent.status(),
      interrupts: agent.interrupts(),
      error: agent.error(),
      messages: agent.messages(),
    }),
  });
  w.__TP_SIM__ = simDriver({ langgraph: target(langgraph), 'ag-ui': target(agUi) });
}

void finish(w, async () => {
  await runAgUi();
  await runLangGraph();
  await simulatorAgents();
});
