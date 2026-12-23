/**
 * What the acceptance pages share: the page's own record of the reports dispatched on it, and the
 * object the node side drives for the run simulator (§14.4). No Threadplane import, so the Angular
 * and the React page answer the node side the same way.
 */

export type SimAdapter = 'langgraph' | 'ag-ui';

/** What the node side reads of a simulator agent: plain data only. */
export interface SimSnapshot {
  status: string;
  interrupts: unknown[];
  error: string | null;
  messages: string[];
}
export type SimResult = SimSnapshot & { outcome: string | null; threw: string | null };

export interface SimDriver {
  submit(adapter: SimAdapter, message: string): Promise<SimResult>;
  /** Answers every pending interrupt with `value`, as an approval card does. */
  resume(adapter: SimAdapter, value: unknown): Promise<SimResult>;
}

/** One thread switch a page performed, and where it fell among the page's reports. */
export interface ThreadSwitch {
  adapter: SimAdapter;
  from: string | null;
  to: string | null;
  /** How many reports the page had heard, from every agent, when it asked for the switch. */
  reportsBefore: number;
  /** The thread of every request the agent's transport served, in order. */
  servedThreads: (string | null)[];
}

export interface AcceptanceWindow extends Window {
  __TP_REPORTS__: unknown[];
  __TP_SWITCHES__: ThreadSwitch[];
  __TP_DONE__?: boolean;
  __TP_ERROR__?: string;
  __TP_SIM__?: SimDriver;
}

/** The slice of a session, or of an agent over one, that the simulator phase touches. */
export interface SimTarget {
  submit(message: string): Promise<unknown>;
  resume(responses: { interruptId: string; status: 'resolved'; value: unknown }[]): Promise<unknown>;
  read(): {
    status: unknown;
    interrupts?: readonly { readonly id: string }[] | undefined;
    error?: { readonly message: string } | undefined;
    messages: readonly { readonly content: unknown }[];
  };
}

/** Starts recording the page's `threadplane:devtools` reports. Call it before creating an agent. */
export function recordReports(): AcceptanceWindow {
  const w = window as unknown as AcceptanceWindow;
  w.__TP_REPORTS__ = [];
  w.__TP_SWITCHES__ = [];
  window.addEventListener('threadplane:devtools', (event) => {
    // A structured copy, so later mutation (there should be none) cannot change what was recorded.
    w.__TP_REPORTS__.push(JSON.parse(JSON.stringify((event as CustomEvent).detail)));
  });
  return w;
}

/** Runs the page's script, then tells the node side it finished, and how. */
export async function finish(w: AcceptanceWindow, run: () => Promise<void>): Promise<void> {
  try {
    await run();
  } catch (error) {
    w.__TP_ERROR__ = error instanceof Error ? `${error.message}\n${error.stack ?? ''}` : String(error);
  } finally {
    w.__TP_DONE__ = true;
  }
}

export async function until(what: string, done: () => boolean): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (!done()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

function snapshotOf(target: SimTarget): SimSnapshot {
  const { status, interrupts, error, messages } = target.read();
  return {
    status: String(status),
    interrupts: JSON.parse(JSON.stringify(interrupts ?? [])) as unknown[],
    error: error?.message ?? null,
    messages: messages.map(({ content }) => (typeof content === 'string' ? content : JSON.stringify(content))),
  };
}

export function simDriver(targets: Partial<Record<SimAdapter, SimTarget>>): SimDriver {
  const settle = async (adapter: SimAdapter, run: (target: SimTarget) => Promise<unknown>): Promise<SimResult> => {
    const target = targets[adapter];
    if (target === undefined) throw new Error(`this page has no ${adapter} agent`);
    let threw: string | null = null;
    let outcome: string | null = null;
    try {
      outcome = String(
        await Promise.race([
          run(target),
          new Promise((_, reject) => setTimeout(() => reject(new Error('the command did not settle in 15 s')), 15_000)),
        ]),
      );
    } catch (error) {
      threw = error instanceof Error ? error.message : String(error);
    }
    return { ...snapshotOf(target), outcome, threw };
  };
  return {
    submit: (adapter, message) => settle(adapter, (target) => target.submit(message)),
    resume: (adapter, value) =>
      settle(adapter, (target) =>
        target.resume(
          (target.read().interrupts ?? []).map(({ id }) => ({ interruptId: id, status: 'resolved' as const, value })),
        ),
      ),
  };
}
