/**
 * Browser entry for the React half of the Threadplane acceptance check — bundled by `threadplane.ts`
 * against a REAL Threadplane build, never against this repo.
 *
 * Two AG-UI agents under `@threadplane/react`'s `AgentProvider`, written as the docs write it: an
 * async `createSession` that spreads the context. React has its own copy of the development tools
 * (`libs/react/src/devtools`), agent ids included, so Angular passing says nothing about it.
 *
 * The first runs once on one thread, switches to another and runs again, as each Angular agent
 * does. The second is on a real network transport aimed at this page's own server, and the node
 * side arms and drives it through `window.__TP_SIM__`.
 *
 * Not in `tsconfig.json`'s include: `@threadplane/*` resolves only through the bundler's aliases.
 */
import { createElement, useEffect, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { createSession, type Session } from '@threadplane/ag-ui';
import { AgentProvider, useAgentSession, type AgentProviderProps } from '@threadplane/react';

import { finish, recordReports, simDriver, until, type SimTarget } from './page-support';
import { scriptedAgent } from './scripted-agent';

const w = recordReports();

interface Mounted {
  session: Session;
  /** Shows the provider on `threadId`, as an app does when its user picks another conversation. */
  show(threadId: string): void;
}

/** One provider, and what the components under it read. */
async function mount(createSessionFor: AgentProviderProps<Session>['createSession'], threadId?: string): Promise<Mounted> {
  let session: Session | undefined;
  function Expose(): ReactNode {
    const current = useAgentSession<Session>();
    useEffect(() => {
      session = current;
    }, [current]);
    return null;
  }
  const root = createRoot(document.body.appendChild(document.createElement('div')));
  const show = (shown: string | undefined): void =>
    root.render(createElement(AgentProvider<Session>, { createSession: createSessionFor, threadId: shown }, createElement(Expose)));
  show(threadId);
  await until('React to mount the provider', () => session !== undefined);
  return { session: session as unknown as Session, show };
}

/** One agent across a thread switch: the provider replaces its session, and it stays one agent. */
async function runAcrossThreads(): Promise<void> {
  const servedThreads: (string | null)[] = [];
  const created: (string | null)[] = [];
  const { session, show } = await mount(async (context) => {
    created.push(context.threadId);
    return createSession({ ...context, agent: scriptedAgent(servedThreads) });
  }, 'react-thread-1');
  await session.submit({ message: 'hi' });
  w.__TP_SWITCHES__.push({
    adapter: 'ag-ui',
    from: created.at(-1) ?? null,
    to: 'react-thread-2',
    reportsBefore: w.__TP_REPORTS__.length,
    servedThreads,
  });
  show('react-thread-2');
  // The provider holds a command from here until the new session is ready, and runs it on that one.
  await until('React to ask for the second session', () => created.at(-1) === 'react-thread-2');
  await session.submit({ message: 'hi again' });
}

void finish(w, async () => {
  await runAcrossThreads();
  const { session } = await mount(async (context) => createSession({ ...context, url: `${location.origin}/agui` }));
  const target: SimTarget = {
    submit: (message) => session.submit({ message }),
    resume: (responses) => session.resume(responses as Parameters<Session['resume']>[0]),
    read: () => session.getSnapshot(),
  };
  w.__TP_SIM__ = simDriver({ 'ag-ui': target });
});
