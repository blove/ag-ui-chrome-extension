import ts from 'typescript';
import { describe, expect, test } from 'vitest';
import happyJsonl from '../../test/fixtures/happy-run.agui.jsonl?raw';
import { aiChunk, langGraphJsonl, type LangGraphTestFrame } from '../../test/langgraph-capture';
import { decodeJsonl, type JsonlLine } from '../jsonl/codec';
import golden from './__golden__/small.spec.ts.txt?raw';
import { toThreadplaneSpec } from './threadplane';

const FILENAME = 'threadplane-localhost-2024-2026-09-30T12-00-00.000Z.spec.ts';
const human = { type: 'human', id: 'h1', content: 'hi' };

/** A finished five-frame run: metadata, the submitted message, two chunks, the final values. */
const smallFrames: LangGraphTestFrame[] = [
  { event: 'metadata', data: { run_id: 'run-1' } },
  { event: 'values', data: { messages: [human] } },
  aiChunk('a1', 'Hel'),
  aiChunk('a1', 'lo'),
  { event: 'values', data: { messages: [human, { type: 'ai', id: 'a1', content: 'Hello' }] } },
];

function linesOf(text: string): JsonlLine[] {
  return decodeJsonl(text).lines;
}

function spec(text: string): string {
  const out = toThreadplaneSpec(linesOf(text), { filename: FILENAME });
  if (out === null) throw new Error('expected a spec');
  return out;
}

/** The body of the `it` whose title names `connId`. */
function caseOf(text: string, connId: string): string {
  const start = text.indexOf(`it("replays connection ${connId} `);
  if (start < 0) throw new Error(`no it for ${connId}`);
  const end = text.indexOf('\n  });', start);
  return text.slice(start, end);
}

/** The first connection's frames, as the generated file's own source evaluates them. */
function framesIn(source: string): unknown[] {
  const start = source.indexOf('const frames_1');
  const literal = source.slice(start, source.indexOf('\n];', start) + 3);
  const js = ts.transpileModule(literal, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  return new Function(`${js}\nreturn frames_1;`)() as unknown[];
}

/** Every identifier the TypeScript scanner sees outside comments, strings and templates' text. */
function codeIdentifiers(source: string): string[] {
  const scanner = ts.createScanner(ts.ScriptTarget.ES2022, true, ts.LanguageVariant.Standard, source);
  const out: string[] = [];
  for (let kind = scanner.scan(); kind !== ts.SyntaxKind.EndOfFileToken; kind = scanner.scan()) {
    if (kind === ts.SyntaxKind.Identifier) out.push(scanner.getTokenText());
  }
  return out;
}

describe('toThreadplaneSpec (T2, T3, T5)', () => {
  test('the whole file for a small capture, as pinned in __golden__/small.spec.ts.txt', () => {
    expect(spec(langGraphJsonl(smallFrames))).toBe(golden);
  });

  test('is deterministic: the same export yields the same text', () => {
    expect(spec(langGraphJsonl(smallFrames))).toBe(spec(langGraphJsonl(smallFrames)));
  });

  test('is null when no connection is LangGraph', () => {
    expect(toThreadplaneSpec(linesOf(happyJsonl), { filename: FILENAME })).toBeNull();
  });

  test('needs no framework: it imports Vitest and @threadplane/langgraph, and nothing else', () => {
    expect([...spec(langGraphJsonl(smallFrames)).matchAll(/^import .* from '(.+)';$/gm)].map((match) => match[1])).toEqual([
      'vitest',
      '@threadplane/langgraph',
    ]);
  });

  test('one it per LangGraph connection, in order, each replaying only its own frames; AG-UI connections are left out', () => {
    const second = langGraphJsonl([{ event: 'metadata', data: { run_id: 'run-2' } }, aiChunk('b1', 'Second')], {
      header: false,
      connId: 'c9',
      firstSeq: 100,
    });
    const agui = happyJsonl.split('\n').slice(1).join('\n').replace(/"connId":"c1"/g, '"connId":"c5"');
    const text = spec(`${langGraphJsonl(smallFrames)}\n${agui}\n${second}`);

    expect(text.match(/\n {2}it\(/g)).toHaveLength(2);
    expect(text.indexOf('replays connection c1 (run run-1)')).toBeLessThan(text.indexOf('replays connection c9 (run run-2)'));
    expect(caseOf(text, 'c1')).toContain('await replay("agent", frames_1)');
    expect(caseOf(text, 'c9')).toContain('await replay("agent", frames_2)');
    const frames2 = text.slice(text.indexOf('const frames_2'), text.indexOf('describe('));
    expect(frames2).toContain('"Second"');
    expect(frames2).not.toContain('"Hel"');
    expect(text).not.toContain('RUN_STARTED');
  });

  test('a join connection (GET, no body) replays under a stand-in assistant id', () => {
    const post = langGraphJsonl([{ event: 'metadata', data: { run_id: 'r-join' } }, aiChunk('m1', 'Hel')]);
    const join = langGraphJsonl([aiChunk('m1', 'lo'), { event: 'values', data: { messages: [] } }], {
      header: false,
      connId: 'c2',
      method: 'GET',
      url: 'http://localhost:2024/threads/t-1/runs/r-join/stream',
      body: null,
      firstSeq: 3,
    });
    const text = spec(`${post}\n${join}`);
    const joinCase = caseOf(text, 'c2');

    expect(joinCase).toContain('replays connection c2 (run r-join)');
    expect(joinCase).toContain('await replay("agent", frames_2)');
    expect(text).toContain('// Connection c2: GET http://localhost:2024/threads/t-1/runs/r-join/stream.');
  });

  test('the captured assistant id is the session’s', () => {
    const text = spec(langGraphJsonl(smallFrames, { body: { assistant_id: 'trip', input: null, command: { resume: 'yes' } } }));
    expect(caseOf(text, 'c1')).toContain('await replay("trip", frames_1)');
  });

  test('assertions are exactly the derived expectations: an absent one is not asserted', () => {
    const frames = [aiChunk('a1', 'Ok'), { event: 'updates', data: { __interrupt__: [{ value: 'q', id: 'i1' }] } }];
    const body = caseOf(spec(langGraphJsonl(frames)), 'c1');
    expect(body).toContain('expect(outcome).toBe("paused");');
    expect(body).toContain('expect(snapshot.interrupts).not.toHaveLength(0);');
    expect(body).not.toContain('messages');
    expect(body).not.toContain('toolCalls');
  });

  test('tool-call names are asserted when the final state holds them', () => {
    const asking = { type: 'ai', id: 'a1', content: '', tool_calls: [{ name: 'lookup', id: 'c1', args: {} }] };
    const frames = [{ event: 'values', data: { messages: [human, asking, { type: 'ai', id: 'a2', content: 'Done' }] } }];
    expect(spec(langGraphJsonl(frames))).toContain(
      'expect(snapshot.toolCalls.map((call) => call.name)).toEqual(expect.arrayContaining(["lookup"]));',
    );
  });

  test('a capture that states nothing certain still gets a case, and no unused variable', () => {
    const body = caseOf(spec(langGraphJsonl([{ event: 'values', data: null }])), 'c1');
    expect(body).toContain('const { outcome } = await replay(');
    expect(body).toContain('expect(outcome).toBeDefined();');
  });

  test('a captured URL cannot close the header comment', () => {
    const text = langGraphJsonl(smallFrames).replace('"url":"http://localhost:2024"', '"url":"http://x/*/y"');
    const out = spec(text);
    expect(out).toContain(' * Origin: http://x/* /y');
  });

  test('no captured string can become code: hostile connId, URL, method, run id and redaction groups stay inert', () => {
    const hostile = 'x\n globalThis.pwned = 1; // */ globalThis.pwned = 2; /* ` ${globalThis.pwned} \u2028 globalThis.pwned = 3; "\'';
    const body = langGraphJsonl([{ event: 'metadata', data: { run_id: hostile } }, aiChunk('a1', hostile)], {
      connId: hostile,
      method: hostile,
      url: `http://localhost:2024/${hostile}`,
      body: { assistant_id: hostile, input: { messages: [{ type: 'human', content: hostile }] } },
    }).replace(
      '"redacted":[]',
      `"redacted":${JSON.stringify(['text', hostile])}`,
    ).replace('"capturedAt":"2026-09-30T12:00:00.000Z"', `"capturedAt":${JSON.stringify(hostile)}`);
    const out = toThreadplaneSpec(linesOf(body), { filename: FILENAME }) ?? '';

    expect(codeIdentifiers(out)).not.toContain('pwned');
    const { diagnostics } = ts.transpileModule(out, {
      reportDiagnostics: true,
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
    });
    expect((diagnostics ?? []).filter((d) => d.category === ts.DiagnosticCategory.Error)).toEqual([]);
  });

  test('no captured text can steer Vitest, which reads pragmas out of a test file’s strings and comments', () => {
    // Assembled, because Vitest would obey them in this file too.
    const pragmas = ['see ', 'vitest-environment-options to {} ', 'vitest-environment comment ', 'jest-environment jsdom\n// ', 'module-tag slow'].join('@');
    const out = spec(
      langGraphJsonl([{ event: 'metadata', data: { run_id: pragmas } }, { event: 'values', data: { messages: [human, { type: 'ai', id: pragmas, content: pragmas }] } }], {
        connId: pragmas,
        url: `http://localhost:2024/${pragmas}`,
        body: { assistant_id: pragmas, input: { [pragmas]: pragmas } },
      }).replace('"url":"http://localhost:2024"', `"url":${JSON.stringify(pragmas)}`),
    );
    expect(out).not.toMatch(/@(?:vitest|jest)-|@module-tag/);
    // The text itself survives: it is only spelled differently.
    expect((framesIn(out)[1] as { data: { messages: { content: string }[] } }).data.messages[1]?.content).toBe(pragmas);
  });

  test('the frames evaluate to exactly what was captured, a __proto__ key included', () => {
    const data = JSON.parse(
      '{"messages":[],"__proto__":{"a":1},"text":"\\"__proto__\\": 1","quoted\\"__proto__":2,"deep":[{"__proto__":null,"at":"me@example.com"}]}',
    ) as unknown;
    const frames = framesIn(spec(langGraphJsonl([{ event: 'values', data }])));
    expect(JSON.stringify(frames)).toBe(JSON.stringify([{ event: 'values', data }]));
  });

  test('shows the request without replaying it, so a prompt or resume value can still be read', () => {
    const out = spec(langGraphJsonl(smallFrames, { body: { assistant_id: 'trip', command: { resume: 'yes */\u2028' } } }));
    expect(out).toContain('// Request, not replayed: {"assistant_id":"trip","command":{"resume":"yes * / "}}\n');
    expect(spec(langGraphJsonl(smallFrames, { method: 'GET', body: null }))).not.toContain('// Request');
  });

  test('a run with no final state says why it is asserted as interrupted', () => {
    const body = caseOf(spec(langGraphJsonl([aiChunk('a1', 'Hel')])), 'c1');
    expect(body).toMatch(/\/\/ .*no final state.*\n\s*expect\(outcome\)\.toBe\("interrupted"\);/);
  });

  test('a header field of the wrong type in an imported file does not throw', () => {
    const body = langGraphJsonl(smallFrames).replace('"url":"http://localhost:2024"', '"url":42');
    expect(spec(body)).toContain(' * Origin: 42');
  });

  test('the output is TypeScript that parses without errors', () => {
    const { diagnostics } = ts.transpileModule(spec(langGraphJsonl(smallFrames)), {
      reportDiagnostics: true,
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
    });
    expect((diagnostics ?? []).filter((d) => d.category === ts.DiagnosticCategory.Error)).toEqual([]);
  });
});
