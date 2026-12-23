/**
 * Browser entry for the React half of the Threadplane acceptance check — bundled by `threadplane.ts`
 * against a REAL Threadplane build, never against this repo.
 *
 * One AG-UI session under `@threadplane/react`'s `AgentProvider`, written as the docs write it: an
 * async `createSession` that spreads the context. React has its own copy of the development tools
 * (`libs/react/src/devtools`), so Angular passing says nothing about it. The session is on a real
 * network transport aimed at this page's own server, and the node side arms and drives it through
 * `window.__TP_SIM__`, as it does the Angular agents.
 *
 * Not in `tsconfig.json`'s include: `@threadplane/*` resolves only through the bundler's aliases.
 */
import { createElement, useEffect, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { createSession, type Session } from '@threadplane/ag-ui';
import { AgentProvider, useAgentSession } from '@threadplane/react';

import { finish, recordReports, simDriver, until, type SimTarget } from './page-support';

const w = recordReports();
let session: Session | undefined;

function Expose(): ReactNode {
  const current = useAgentSession<Session>();
  useEffect(() => {
    session = current;
  }, [current]);
  return null;
}

void finish(w, async () => {
  createRoot(document.body.appendChild(document.createElement('div'))).render(
    createElement(
      AgentProvider<Session>,
      { createSession: async (context) => createSession({ ...context, url: `${location.origin}/agui` }) },
      createElement(Expose),
    ),
  );
  await until('React to mount the provider', () => session !== undefined);
  const mounted = session as Session;
  const target: SimTarget = {
    submit: (message) => mounted.submit({ message }),
    resume: (responses) => mounted.resume(responses as Parameters<Session['resume']>[0]),
    read: () => mounted.getSnapshot(),
  };
  w.__TP_SIM__ = simDriver({ 'ag-ui': target });
});
