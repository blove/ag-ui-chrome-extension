import { describe, it, expect } from 'vitest';
import {
  AGUI_DT_SOURCE,
  PROTOCOL_VERSION,
  isInjectMessage,
  type InjectMessage,
  type WireFrame,
} from './protocol';

const connOpen: InjectMessage = {
  source: AGUI_DT_SOURCE,
  v: PROTOCOL_VERSION,
  kind: 'conn-open',
  connId: 'c1',
  tMs: 12.5,
  method: 'POST',
  url: 'http://localhost:3000/api/copilotkit/agent/default/run',
  contentType: 'text/event-stream',
  input: { threadId: 't_1', runId: 'r_1', messages: [] },
};

const frames: InjectMessage = {
  source: AGUI_DT_SOURCE,
  v: PROTOCOL_VERSION,
  kind: 'frames',
  connId: 'c1',
  frames: [
    { kind: 'event', tMs: 13, raw: '{"type":"RUN_STARTED"}' },
    { kind: 'keepalive', tMs: 14, raw: ':ping\n\n', comment: 'ping' },
  ],
};

const goodFrame: WireFrame = { kind: 'event', tMs: 13, raw: '{"type":"RUN_STARTED"}' };

const connClose: InjectMessage = {
  source: AGUI_DT_SOURCE,
  v: PROTOCOL_VERSION,
  kind: 'conn-close',
  connId: 'c1',
  tMs: 99,
  reason: 'complete',
};

const binary: InjectMessage = {
  source: AGUI_DT_SOURCE,
  v: PROTOCOL_VERSION,
  kind: 'binary',
  connId: 'c2',
  tMs: 42,
  contentType: 'application/vnd.ag-ui.event+proto',
  bytes: 2048,
};

/**
 * The message that used to be about the capture layer rather than about the page's traffic.
 *
 * It is NOT an `InjectMessage` any more, which is why it is typed loosely here. The presence
 * signal moved to the ISOLATED-world relay's `chrome.runtime` port, out of the page's view, and
 * this shape is what a page that had read the old source would try. Kept as a rejection fixture
 * so "the arm was deleted" and "the arm is refused at the boundary" cannot drift apart.
 */
const captureInstalled: Record<string, unknown> = {
  source: AGUI_DT_SOURCE,
  v: PROTOCOL_VERSION,
  kind: 'capture-installed',
  tMs: 0.5,
};

/** A copy of `message` with one key removed, so "missing field" cases stay readable. */
function without(message: InjectMessage, key: string): Record<string, unknown> {
  const copy: Record<string, unknown> = { ...message };
  delete copy[key];
  return copy;
}

describe('constants', () => {
  it('pins the literals the relay matches on', () => {
    expect(AGUI_DT_SOURCE).toBe('agui-dt');
    expect(PROTOCOL_VERSION).toBe(1);
  });
});

describe('isInjectMessage — accepts every message the contract defines', () => {
  it('accepts conn-open', () => {
    expect(isInjectMessage(connOpen)).toBe(true);
  });

  it('accepts frames, including an empty batch', () => {
    expect(isInjectMessage(frames)).toBe(true);
    expect(isInjectMessage({ ...frames, frames: [] })).toBe(true);
  });

  it('accepts conn-close for every reason', () => {
    for (const reason of ['complete', 'error', 'aborted'] as const) {
      expect(isInjectMessage({ ...connClose, reason })).toBe(true);
    }
  });

  it('accepts binary, including a zero-byte body', () => {
    expect(isInjectMessage(binary)).toBe(true);
    expect(isInjectMessage({ ...binary, bytes: 0 })).toBe(true);
  });

  it('accepts conn-open with an explicitly undefined input', () => {
    expect(isInjectMessage({ ...connOpen, input: undefined })).toBe(true);
  });

  it('accepts a null contentType on conn-open', () => {
    expect(isInjectMessage({ ...connOpen, contentType: null })).toBe(true);
  });

  it('accepts messages that survived a structured clone', () => {
    for (const message of [connOpen, frames, connClose, binary]) {
      expect(isInjectMessage(structuredClone(message))).toBe(true);
    }
  });

  it('narrows the type so the relay can switch on kind', () => {
    const value: unknown = frames;
    if (!isInjectMessage(value)) throw new Error('expected a valid message');
    const kinds: string[] = [];
    if (value.kind === 'frames') {
      const list: WireFrame[] = value.frames;
      kinds.push(...list.map((f) => f.kind));
    }
    expect(kinds).toEqual(['event', 'keepalive']);
  });
});

describe('isInjectMessage — rejects anything else', () => {
  it('rejects non-objects', () => {
    for (const value of [null, undefined, 0, 1, '', 'agui-dt', true, Symbol('x'), () => 0]) {
      expect(isInjectMessage(value)).toBe(false);
    }
  });

  it('rejects arrays', () => {
    expect(isInjectMessage([])).toBe(false);
    expect(isInjectMessage([connOpen])).toBe(false);
  });

  it('rejects a foreign or missing source tag', () => {
    expect(isInjectMessage({ ...connOpen, source: 'other-tool' })).toBe(false);
    expect(isInjectMessage({ ...connOpen, source: undefined })).toBe(false);
    expect(isInjectMessage(without(connOpen, 'source'))).toBe(false);
  });

  it('rejects a foreign protocol version', () => {
    expect(isInjectMessage({ ...connOpen, v: 2 })).toBe(false);
    expect(isInjectMessage({ ...connOpen, v: '1' })).toBe(false);
  });

  it('rejects an unknown or missing kind', () => {
    expect(isInjectMessage({ ...connOpen, kind: 'conn-reopen' })).toBe(false);
    expect(isInjectMessage({ source: AGUI_DT_SOURCE, v: 1, connId: 'c1' })).toBe(false);
  });

  it('rejects a missing or empty connId', () => {
    expect(isInjectMessage({ ...connOpen, connId: '' })).toBe(false);
    expect(isInjectMessage({ ...connOpen, connId: 7 })).toBe(false);
    expect(isInjectMessage(without(connOpen, 'connId'))).toBe(false);
  });

  it('rejects non-finite timestamps', () => {
    expect(isInjectMessage({ ...connOpen, tMs: Number.NaN })).toBe(false);
    expect(isInjectMessage({ ...connOpen, tMs: Number.POSITIVE_INFINITY })).toBe(false);
    expect(isInjectMessage({ ...connOpen, tMs: '12' })).toBe(false);
  });

  it('rejects conn-open without an input key', () => {
    expect(isInjectMessage(without(connOpen, 'input'))).toBe(false);
  });

  it('rejects conn-open with a non-string method or url', () => {
    expect(isInjectMessage({ ...connOpen, method: 7 })).toBe(false);
    expect(isInjectMessage({ ...connOpen, url: null })).toBe(false);
  });

  it('rejects frames that are not an array', () => {
    expect(isInjectMessage({ ...frames, frames: '[]' })).toBe(false);
    expect(isInjectMessage({ ...frames, frames: { 0: frames.kind } })).toBe(false);
  });

  it('rejects a batch containing one malformed frame', () => {
    const bad: unknown[] = [
      { kind: 'event', tMs: 1, raw: 1 },
      { kind: 'event', tMs: 'soon', raw: 'x' },
      { kind: 'keepalive', tMs: 1, raw: ':x\n\n' },
      { kind: 'chunk', tMs: 1, raw: 'x' },
      null,
      'data: x',
    ];
    for (const frame of bad) {
      expect(isInjectMessage({ ...frames, frames: [goodFrame, frame] })).toBe(false);
    }
  });

  it('rejects an unknown close reason', () => {
    expect(isInjectMessage({ ...connClose, reason: 'timeout' })).toBe(false);
    expect(isInjectMessage({ ...connClose, reason: undefined })).toBe(false);
  });

  /*
   * EVERY message that crosses this boundary belongs to a connection, and that is the privacy
   * property, not a tidiness one.
   *
   * `postMessage` reaches the page's own `message` listeners, so a message the extension sends
   * unprompted at `document_start` announces the extension to every page on a granted origin —
   * including the ones that never speak AG-UI. There is now no such message: a `postMessage` from
   * us is always downstream of a `fetch`, an `XMLHttpRequest` or an `EventSource` the page opened
   * itself. The presence signal lives on the relay's `chrome.runtime` port instead.
   *
   * These cases exist so nothing quietly puts it back, and so the shape a page might forge — the
   * one that used to make the panel claim capture on a document with no hooks in it — stays
   * refused rather than merely absent.
   */
  it('rejects the capture-installed announcement, which is not a message any more', () => {
    expect(isInjectMessage(captureInstalled)).toBe(false);
    expect(isInjectMessage({ ...captureInstalled, tMs: 0 })).toBe(false);
    expect(isInjectMessage(structuredClone(captureInstalled))).toBe(false);
    // Nor with a connection bolted on to satisfy the arms that do have one.
    expect(isInjectMessage({ ...captureInstalled, connId: 'c1' })).toBe(false);
  });

  it('rejects every connectionless kind, whatever it calls itself', () => {
    for (const kind of ['capture-installed', 'capture-loaded', 'installed', 'hello']) {
      expect(isInjectMessage({ source: AGUI_DT_SOURCE, v: PROTOCOL_VERSION, kind, tMs: 1 })).toBe(
        false,
      );
    }
  });

  it('rejects binary without a byte count or content type', () => {
    expect(isInjectMessage({ ...binary, bytes: -1 })).toBe(false);
    expect(isInjectMessage({ ...binary, bytes: Number.NaN })).toBe(false);
    expect(isInjectMessage({ ...binary, contentType: null })).toBe(false);
  });
});

describe('isInjectMessage — hostile input from the page', () => {
  it('returns false instead of throwing when a getter throws', () => {
    const hostile = {
      source: AGUI_DT_SOURCE,
      v: PROTOCOL_VERSION,
      kind: 'conn-open',
      connId: 'c1',
      get tMs(): number {
        throw new Error('boom');
      },
    };
    expect(() => isInjectMessage(hostile)).not.toThrow();
    expect(isInjectMessage(hostile)).toBe(false);
  });

  it('returns false instead of throwing for a Proxy with hostile traps', () => {
    const hostile = new Proxy(
      {},
      {
        get(): never {
          throw new Error('boom');
        },
        has(): never {
          throw new Error('boom');
        },
        getOwnPropertyDescriptor(): never {
          throw new Error('boom');
        },
      },
    );
    expect(isInjectMessage(hostile)).toBe(false);
  });

  it('returns false instead of throwing when frames.every is poisoned', () => {
    const hostileFrames = Object.assign([], {
      every(): never {
        throw new Error('boom');
      },
    });
    expect(isInjectMessage({ ...frames, frames: hostileFrames })).toBe(false);
  });

  it('handles a null-prototype message body', () => {
    const bare = Object.assign(Object.create(null) as Record<string, unknown>, connOpen);
    expect(isInjectMessage(bare)).toBe(true);
  });

  it('rejects a message whose fields are carried on the prototype', () => {
    const proto = {
      source: AGUI_DT_SOURCE,
      v: PROTOCOL_VERSION,
      kind: 'conn-close',
      reason: 'complete',
      tMs: 1,
    };
    const inherited = Object.create(proto) as Record<string, unknown>;
    inherited.connId = 'c1';
    // Own-property-strict by design: `structuredClone` flattens the prototype chain, so a real
    // postMessage never delivers this shape, and a page that manufactures one is doing so
    // deliberately. The guard is a security boundary, so it takes the strict reading.
    expect(isInjectMessage(inherited)).toBe(false);
  });

  it('rejects a lookalike that inherits only the source tag', () => {
    const tagged = Object.create({ source: AGUI_DT_SOURCE }) as Record<string, unknown>;
    Object.assign(tagged, without(connOpen, 'source'));
    expect(isInjectMessage(tagged)).toBe(false);
  });

  it('is not fooled by Object.prototype pollution', () => {
    const polluted: Record<string, unknown> = { ...connOpen };
    delete polluted.method;
    const objectProto = Object.prototype as unknown as Record<string, unknown>;
    objectProto.method = 'POST';
    try {
      expect(isInjectMessage(polluted)).toBe(false);
    } finally {
      delete objectProto.method;
    }
  });
});

/**
 * The `info` arm — the one message whose payload is a nested structure the panel renders and an
 * export writes into a file someone shares. The MAIN world is the page's world, so a page can post
 * a lookalike; the guard is what stands between one and the service worker.
 */
describe('isInjectMessage — the info arm', () => {
  const info: InjectMessage = {
    source: AGUI_DT_SOURCE,
    v: PROTOCOL_VERSION,
    kind: 'info',
    connId: 'c1',
    tMs: 4,
    url: 'https://example.test/api/copilotkit/info',
    info: {
      version: '1.52.1-next.1',
      mode: 'multi-route',
      agents: [{ id: 'default', name: 'default', description: '' }],
    },
  };

  it('accepts a well-formed info message in both runtime modes', () => {
    expect(isInjectMessage(info)).toBe(true);
    expect(isInjectMessage({ ...info, info: { ...info.info, mode: 'single-route' } })).toBe(true);
    expect(isInjectMessage({ ...info, info: { version: null, mode: 'multi-route', agents: null } }))
      .toBe(true);
  });

  it('rejects it without a connection, like every other arm', () => {
    // Every arm belongs to a connection, and that is a privacy property rather than a convention:
    // it is what makes "the page only sees traffic it caused" true by construction.
    expect(isInjectMessage(without(info, 'connId'))).toBe(false);
    expect(isInjectMessage({ ...info, connId: '' })).toBe(false);
  });

  it('rejects a missing or non-string url', () => {
    expect(isInjectMessage(without(info, 'url'))).toBe(false);
    expect(isInjectMessage({ ...info, url: 42 })).toBe(false);
  });

  it('rejects a missing or non-finite timestamp', () => {
    expect(isInjectMessage(without(info, 'tMs'))).toBe(false);
    expect(isInjectMessage({ ...info, tMs: Number.NaN })).toBe(false);
  });

  it('rejects a payload that is not a RuntimeInfo', () => {
    expect(isInjectMessage(without(info, 'info'))).toBe(false);
    expect(isInjectMessage({ ...info, info: null })).toBe(false);
    expect(isInjectMessage({ ...info, info: 'agents' })).toBe(false);
    expect(isInjectMessage({ ...info, info: { version: '1', agents: null } })).toBe(false);
    expect(isInjectMessage({ ...info, info: { ...info.info, mode: 'sideways' } })).toBe(false);
    expect(isInjectMessage({ ...info, info: { ...info.info, agents: [{ id: 'a' }] } })).toBe(false);
  });

  it('rejects a payload whose fields are inherited rather than owned', () => {
    expect(isInjectMessage({ ...info, info: Object.create(info.info) as unknown })).toBe(false);
  });

  it('does not throw on a payload with a hostile getter', () => {
    const hostile = {
      ...info,
      info: {
        get version(): string {
          throw new Error('boom');
        },
        mode: 'multi-route',
        agents: null,
      },
    };
    expect(isInjectMessage(hostile)).toBe(false);
  });
});

describe('isInjectMessage — the event name on a frame (L1)', () => {
  function framesWith(frame: unknown): unknown {
    return { source: AGUI_DT_SOURCE, v: PROTOCOL_VERSION, kind: 'frames', connId: 'c1', frames: [frame] };
  }

  it('accepts an event frame carrying a string eventName', () => {
    const named: WireFrame = { kind: 'event', tMs: 1, raw: '{"run_id":"r1"}', eventName: 'metadata' };
    expect(isInjectMessage(framesWith(named))).toBe(true);
  });

  it('accepts an event frame with no eventName, as every AG-UI frame is', () => {
    expect(isInjectMessage(framesWith({ kind: 'event', tMs: 1, raw: '{}' }))).toBe(true);
  });

  it('rejects an eventName that is not a string', () => {
    for (const eventName of [1, null, {}, ['values'], true]) {
      expect(isInjectMessage(framesWith({ kind: 'event', tMs: 1, raw: '{}', eventName }))).toBe(false);
    }
  });

  it('ignores an inherited eventName rather than trusting it', () => {
    const frame = Object.create({ eventName: 42 }) as Record<string, unknown>;
    frame.kind = 'event';
    frame.tMs = 1;
    frame.raw = '{}';
    expect(isInjectMessage(framesWith(frame))).toBe(true);
  });
});

/**
 * The `signals` arm — a Threadplane devtools report (design G5).
 *
 * The one arm that does NOT belong to a connection: it is downstream of a `threadplane:devtools`
 * event the page itself dispatched, not of a request. The privacy property it keeps is the same
 * one the connection rule exists for — nothing crosses that the page did not provoke — and the
 * cases below hold that the connection rule still applies to every OTHER arm.
 */
/** The `render` arm — a Threadplane render report (UI inspector U4/U5), connectionless like `signals`. */
describe('isInjectMessage — the render arm', () => {
  const report = {
    v: 1,
    kind: 'render',
    surface: 's1',
    seq: 1,
    registry: ['Text'],
    elements: [{ key: 'root', type: 'Text', state: 'mounted' }],
    tMs: 3,
  } as const;
  const render: InjectMessage = {
    source: AGUI_DT_SOURCE,
    v: PROTOCOL_VERSION,
    kind: 'render',
    report: { ...report, registry: [...report.registry], elements: report.elements.map((e) => ({ ...e })) },
  };

  it('accepts a well-formed render report with no connection', () => {
    expect(isInjectMessage(render)).toBe(true);
    expect(isInjectMessage(structuredClone(render))).toBe(true);
  });

  it('rejects a missing, malformed or misfiled report', () => {
    expect(isInjectMessage(without(render, 'report'))).toBe(false);
    expect(isInjectMessage({ ...render, report: null })).toBe(false);
    expect(isInjectMessage({ ...render, report: { ...report, extra: 1 } })).toBe(false);
    expect(isInjectMessage({ ...render, report: { ...report, elements: [{ key: 'a', type: 'A', state: 'shown' }] } })).toBe(false);
    // A render report under the signals arm, and a signals report under the render arm.
    expect(isInjectMessage({ ...render, kind: 'signals' })).toBe(false);
    expect(
      isInjectMessage({
        ...render,
        report: { v: 1, agent: 'a', adapter: 'ag-ui', seq: 1, eventType: 'X', wrote: ['messages'], tMs: 1 },
      }),
    ).toBe(false);
  });

  it('does not throw on a report with a hostile getter', () => {
    const hostile = {
      ...render,
      report: {
        ...report,
        get elements(): unknown[] {
          throw new Error('boom');
        },
      },
    };
    expect(() => isInjectMessage(hostile)).not.toThrow();
    expect(isInjectMessage(hostile)).toBe(false);
  });
});

describe('isInjectMessage — the signals arm', () => {
  const report = {
    v: 1,
    agent: 'agent-1',
    adapter: 'langgraph',
    seq: 1,
    eventType: 'values',
    wrote: ['values', 'messages'],
    tMs: 12.5,
  } as const;
  const signals: InjectMessage = {
    source: AGUI_DT_SOURCE,
    v: PROTOCOL_VERSION,
    kind: 'signals',
    report: { ...report, wrote: [...report.wrote] },
  };

  it('accepts a well-formed report with no connection', () => {
    expect(isInjectMessage(signals)).toBe(true);
    expect(isInjectMessage(structuredClone(signals))).toBe(true);
  });

  it('accepts a v2 report inside a message whose own version is still 1', () => {
    const v2 = { ...report, v: 2, adapter: 'ag-ui', wrote: ['interrupts'] };
    expect(isInjectMessage({ ...signals, report: v2 })).toBe(true);
    expect(isInjectMessage({ ...signals, v: 2, report: v2 })).toBe(false);
  });

  it('rejects a missing or malformed report', () => {
    expect(isInjectMessage(without(signals, 'report'))).toBe(false);
    expect(isInjectMessage({ ...signals, report: null })).toBe(false);
    expect(isInjectMessage({ ...signals, report: { ...report, wrote: ['password'] } })).toBe(false);
    expect(isInjectMessage({ ...signals, report: { ...report, extra: 1 } })).toBe(false);
    expect(isInjectMessage({ ...signals, report: Object.create(report) as unknown })).toBe(false);
  });

  it('rejects a report carried on the prototype rather than owned', () => {
    const message = Object.create({ report }) as Record<string, unknown>;
    message.source = AGUI_DT_SOURCE;
    message.v = PROTOCOL_VERSION;
    message.kind = 'signals';
    expect(isInjectMessage(message)).toBe(false);
  });

  it('does not throw on a report with a hostile getter', () => {
    const hostile = {
      ...signals,
      report: {
        ...report,
        get wrote(): string[] {
          throw new Error('boom');
        },
      },
    };
    expect(isInjectMessage(hostile)).toBe(false);
  });

  it('does not exempt any other arm from naming its connection', () => {
    expect(isInjectMessage(without(connOpen, 'connId'))).toBe(false);
    expect(isInjectMessage({ ...without(frames, 'connId'), report })).toBe(false);
  });
});
