/**
 * T7: the acceptance test for the Threadplane export — generated specs, run and type-checked
 * against a real `@threadplane/langgraph`.
 *
 *   pnpm verify:threadplane [<threadplane-checkout>] [--mutate]
 *
 * With no argument it uses the published package this workspace installs, and CI runs it that way.
 * Given a checkout, it uses the packages built in its `dist/libs`, to try a release before it ships.
 *
 * For every capture below, plain and with every redaction group, the spec the Export button would
 * produce is written to a temporary folder in this package, type-checked, and run by Vitest. The
 * folder is removed afterwards whatever happens.
 *
 * `--mutate` flips one generated expectation. The run must then fail: that is the proof the
 * green run asserts something.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// The harness scenarios are the same frames the e2e serves over real SSE. The harness file
// imports `@devtools/…`, which this package's tsconfig maps back onto `src/` for this import.
import { requireLangGraphScenario } from '../../harness/fixtures/langgraph';
import { toThreadplaneSpec } from '../src/core/fixture/threadplane';
import { ALL_REDACTION_GROUPS, type RedactionGroup } from '../src/core/jsonl/redact';
import { buildExport } from '../src/panel/export/build';
import { applyLoaded } from '../src/panel/import/apply-loaded';
import { loadJsonl } from '../src/panel/import/load-jsonl';
import { initialPanelState } from '../src/panel/model/panel-types';
import { aiChunk, DEFAULT_LG_BODY, langGraphJsonl } from '../src/test/langgraph-capture';

const PACKAGE_DIR = fileURLToPath(new URL('..', import.meta.url));
const EXPORTED_AT = '2026-09-30T12:00:00.000Z';

interface Capture {
  readonly name: string;
  readonly jsonl: string;
}

function captures(): Capture[] {
  const reasoning = readFileSync(new URL('../src/test/fixtures/lg-reasoning.agui.jsonl', import.meta.url), 'utf8');
  const tools = requireLangGraphScenario('lg-tools-subgraph');
  const interrupt = requireLangGraphScenario('lg-interrupt');
  const join = requireLangGraphScenario('lg-join');
  const joinFrames = join.joinFrames ?? [];
  const joinCapture = [
    langGraphJsonl(join.frames),
    // S8: the join is its own connection — a GET with no body, continuing the POST's numbering.
    langGraphJsonl(joinFrames, {
      connId: 'c2',
      method: 'GET',
      url: 'http://localhost:2024/threads/t-1/runs/r-join/stream',
      body: null,
      header: false,
      firstSeq: join.frames.length + 1,
    }),
  ].join('\n');
  // The run that answers lg-interrupt's question: a `command.resume` body with `input: null`.
  const resume = langGraphJsonl(
    [
      { event: 'metadata', data: { run_id: 'r-resume', attempt: 1 } },
      aiChunk('m2', 'Deleted the file.', { chunk_position: 'last' }),
      {
        event: 'values',
        data: {
          messages: [
            { type: 'human', id: 'h1', content: 'delete the file' },
            { type: 'ai', id: 'm1', content: 'I need your approval first.' },
            { type: 'ai', id: 'm2', content: 'Deleted the file.' },
          ],
        },
      },
    ],
    { body: { assistant_id: 'agent', input: null, command: { resume: 'approved' }, stream_mode: DEFAULT_LG_BODY.stream_mode } },
  );
  // lg-tools-subgraph's final `values` drops the tool-calling AI message, so it asserts no tool
  // names. This capture keeps it, so the tool-name assertion is run for real too.
  const human = { type: 'human', id: 'h1', content: 'weather in SF?' };
  const toolCalls = langGraphJsonl([
    { event: 'metadata', data: { run_id: 'r-tool-calls', attempt: 1 } },
    { event: 'values', data: { messages: [human] } },
    aiChunk('m1', [], {
      tool_call_chunks: [{ index: 0, id: 'call_1', name: 'get_weather', args: '{"city":"SF"}', type: 'tool_call_chunk' }],
    }),
    aiChunk('m1', [], { chunk_position: 'last' }),
    { event: 'messages', data: [{ type: 'tool', id: 't1', tool_call_id: 'call_1', content: 'Sunny' }, { langgraph_node: 'tools' }] },
    aiChunk('m2', 'It is sunny in SF.', { chunk_position: 'last' }),
    {
      event: 'values',
      data: {
        messages: [
          human,
          { type: 'ai', id: 'm1', content: '', tool_calls: [{ name: 'get_weather', args: { city: 'SF' }, id: 'call_1', type: 'tool_call' }] },
          { type: 'tool', id: 't1', tool_call_id: 'call_1', content: 'Sunny' },
          { type: 'ai', id: 'm2', content: 'It is sunny in SF.' },
        ],
      },
    },
  ]);
  // Text that would steer Vitest from inside the generated file, and a key that would set a
  // prototype there. The at signs are joined on so that no tool reads the pragmas in this file.
  const pragmas = ['Put the ', 'vitest-environment comment first, or ', 'vitest-environment-options to pass JSON.\n// ', 'module-tag slow'].join('@');
  const hostile = langGraphJsonl(
    [
      { event: 'metadata', data: { run_id: pragmas } },
      {
        event: 'values',
        data: JSON.parse(
          `{"messages":[{"type":"human","id":"h1","content":"hi"},{"type":"ai","id":"a1","content":${JSON.stringify(pragmas)}}],"__proto__":{"a":1},"__interrupt__":[{"id":"i1","value":{"__proto__":{"b":1}}}]}`,
        ) as unknown,
      },
    ],
    { connId: pragmas, body: { assistant_id: pragmas, input: { [pragmas]: pragmas } } },
  );
  return [
    { name: 'hostile', jsonl: hostile },
    { name: 'lg-reasoning', jsonl: reasoning },
    { name: 'lg-tools-subgraph', jsonl: langGraphJsonl(tools.frames) },
    { name: 'lg-interrupt', jsonl: langGraphJsonl(interrupt.frames) },
    { name: 'lg-join', jsonl: joinCapture },
    { name: 'lg-resume', jsonl: resume },
    { name: 'lg-tool-calls', jsonl: toolCalls },
    // The capture the store's export screenshot photographs with its Threadplane button enabled:
    // the caption says the test is ready to run, so the spec it generates is held to that here.
    {
      name: 'listing-demo-langgraph',
      jsonl: readFileSync(new URL('../listing/fixtures/demo-langgraph.agui.jsonl', import.meta.url), 'utf8'),
    },
  ];
}

/** The spec the Export button produces for this capture: loaded, exported with `groups`, generated. */
function specFor(capture: Capture, groups: RedactionGroup[], filename: string): string {
  const state = applyLoaded(initialPanelState(), loadJsonl(capture.jsonl), `${capture.name}.agui.jsonl`, 0);
  const { lines } = buildExport(state, { scope: null, groups, toolVersion: 'verify-threadplane', exportedAtIso: EXPORTED_AT });
  const spec = toThreadplaneSpec(lines, { filename });
  if (spec === null) throw new Error(`${capture.name}: no LangGraph connection in the export`);
  return spec;
}

/** The start of each kind of assertion the export can write. */
const ASSERTIONS = [
  'expect(outcome).toBe("',
  'expect(snapshot.interrupts)',
  'expect(snapshot.messages.find(',
  'expect(snapshot.toolCalls.map(',
] as const;

/** Flip the first outcome assertion. */
function mutate(spec: string): { spec: string; description: string } | undefined {
  const match = /expect\(outcome\)\.toBe\("(\w+)"\);/.exec(spec);
  if (match === null) return undefined;
  const flipped = match[1] === 'success' ? 'error' : 'success';
  return {
    spec: spec.replace(match[0], `expect(outcome).toBe("${flipped}");`),
    description: `outcome "${match[1] ?? ''}" → "${flipped}"`,
  };
}

/** One entry point of a package built in a checkout's `dist/libs`. */
interface BuiltEntry {
  readonly specifier: string;
  readonly runtime: string;
  readonly types: string;
}

/** Every entry point of the two packages a spec reaches: `@threadplane/core/tools` and the like too. */
function builtEntries(checkout: string): BuiltEntry[] {
  return ['langgraph', 'core'].flatMap((name) => {
    const root = join(checkout, 'dist/libs', name);
    const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
      exports: Record<string, { types?: string; default?: string }>;
    };
    return Object.entries(manifest.exports).flatMap(([key, { types, default: runtime }]) =>
      types === undefined || runtime === undefined
        ? []
        : [{ specifier: join(`@threadplane/${name}`, key), runtime: join(root, runtime), types: join(root, types) }],
    );
  });
}

/**
 * The specs must type-check under the flags an app is likely to have on, not just run under
 * Vitest's transpile-only pipeline.
 */
function typecheckConfig(entries: readonly BuiltEntry[]): object {
  return {
    compilerOptions: {
      target: 'ES2022',
      lib: ['ES2022', 'DOM'],
      module: 'ESNext',
      moduleResolution: 'bundler',
      strict: true,
      noUnusedLocals: true,
      noUnusedParameters: true,
      noImplicitReturns: true,
      noPropertyAccessFromIndexSignature: true,
      noUncheckedIndexedAccess: true,
      exactOptionalPropertyTypes: true,
      noEmit: true,
      skipLibCheck: true,
      types: [],
      paths: Object.fromEntries(entries.map(({ specifier, types }) => [specifier, [types]])),
    },
    include: ['./*.spec.ts'],
  };
}

function vitestConfig(entries: readonly BuiltEntry[]): string {
  const alias = entries.map(({ specifier, runtime }) => `{ find: /^${specifier.replaceAll('/', '\\/')}$/, replacement: ${JSON.stringify(runtime)} }`);
  // Built packages are inlined, so the alias also reaches the import one makes of the other.
  // The specs share nothing, so one worker runs them all instead of starting one for each.
  return `export default {
  resolve: { alias: [${alias.join(', ')}] },
  test: { isolate: false, maxWorkers: 1, server: { deps: { inline: [/dist\\/libs/] } } },
};
`;
}

interface RunResult {
  readonly code: number;
  readonly output: string;
}

const running = new Set<ReturnType<typeof spawn>>();

function run(command: string, args: string[], cwd: string): Promise<RunResult> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(command, args, { cwd, env: { ...process.env, CI: '1', NO_COLOR: '1' } });
    running.add(child);
    let output = '';
    const take = (chunk: Buffer): void => {
      output += chunk.toString();
    };
    child.stdout.on('data', take);
    child.stderr.on('data', take);
    child.on('error', reject);
    child.on('close', (code) => {
      running.delete(child);
      resolvePromise({ code: code ?? 1, output });
    });
  });
}

/** Vitest's closing lines, e.g. `Test Files  10 passed (10)` and `Tests  12 passed (12)`. */
function vitestSummary(output: string): string[] {
  return output
    .split('\n')
    // eslint-disable-next-line no-control-regex -- colour codes, in case a tool ignores NO_COLOR
    .map((line) => line.replace(/\u001b\[[0-9;]*m/g, '').trim())
    .filter((line) => /^(Test Files|Tests)\s/.test(line));
}

async function main(): Promise<number> {
  const args = process.argv.slice(2);
  const mutateFlag = args.includes('--mutate');
  const checkout = args.find((arg) => !arg.startsWith('--'));
  let entries: BuiltEntry[] = [];
  if (checkout !== undefined) {
    if (!existsSync(join(resolve(checkout), 'dist/libs/langgraph/package.json'))) {
      console.error(`verify:threadplane: ${resolve(checkout)} has no built @threadplane/langgraph (dist/libs/langgraph)`);
      return 2;
    }
    entries = builtEntries(resolve(checkout));
  }

  const outDir = mkdtempSync(join(PACKAGE_DIR, '.threadplane-replay-'));
  const cleanUp = (): void => rmSync(outDir, { recursive: true, force: true });
  const onSignal = (signal: NodeJS.Signals): void => {
    for (const child of running) child.kill(signal);
    cleanUp();
    process.exit(130);
  };
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);
  process.on('SIGHUP', onSignal);

  let vitest: RunResult;
  let tsc: RunResult;
  const written: string[] = [];
  // A generator that stopped asserting would still pass both checks, so every kind must appear.
  const asserted = new Map<string, number>(ASSERTIONS.map((kind) => [kind, 0]));
  let mutation: string | undefined;
  try {
    for (const capture of captures()) {
      for (const [suffix, groups] of [
        ['', []],
        ['-redacted', [...ALL_REDACTION_GROUPS]],
      ] as const) {
        const filename = `${capture.name}${suffix}.spec.ts`;
        let spec = specFor(capture, [...groups], filename);
        const mutated = mutateFlag && mutation === undefined ? mutate(spec) : undefined;
        if (mutated !== undefined) {
          spec = mutated.spec;
          mutation = `${filename}: ${mutated.description}`;
        }
        writeFileSync(join(outDir, filename), spec);
        for (const kind of ASSERTIONS) asserted.set(kind, (asserted.get(kind) ?? 0) + spec.split(kind).length - 1);
        written.push(filename);
      }
    }
    writeFileSync(join(outDir, 'tsconfig.json'), `${JSON.stringify(typecheckConfig(entries), null, 2)}\n`);
    writeFileSync(join(outDir, 'vitest.config.mjs'), vitestConfig(entries));

    const bin = join(PACKAGE_DIR, 'node_modules/.bin');
    [tsc, vitest] = await Promise.all([
      run(join(bin, 'tsc'), ['-p', outDir], PACKAGE_DIR),
      run(join(bin, 'vitest'), ['run', '--root', outDir, '--config', join(outDir, 'vitest.config.mjs')], PACKAGE_DIR),
    ]);
  } finally {
    cleanUp();
  }

  if (tsc.code !== 0) console.log(tsc.output);
  if (vitest.code !== 0) console.log(vitest.output);
  console.log('── verify:threadplane ──');
  console.log(`threadplane: ${checkout === undefined ? `published ${installedVersion()}` : resolve(checkout)}`);
  console.log(`specs:       ${String(written.length)} (${written.join(', ')})`);
  if (mutation !== undefined) console.log(`mutation:    ${mutation}`);
  console.log(`type check:  ${tsc.code === 0 ? 'passed' : `FAILED (exit ${String(tsc.code)})`}`);
  console.log(`vitest:      ${vitest.code === 0 ? 'passed' : `FAILED (exit ${String(vitest.code)})`}`);
  for (const line of vitestSummary(vitest.output)) console.log(`             ${line}`);

  const missing = ASSERTIONS.filter((kind) => asserted.get(kind) === 0);
  console.log(`assertions:  ${[...asserted].map(([kind, count]) => `${String(count)} ${kind}`).join(', ')}`);
  if (missing.length > 0) console.log(`MISSING:     no spec asserts ${missing.join(' or ')}`);

  const ok = tsc.code === 0 && vitest.code === 0 && missing.length === 0;
  console.log(`result:      ${ok ? 'PASS' : 'FAIL'}`);
  return ok ? 0 : 1;
}

function installedVersion(): string {
  const manifest = JSON.parse(readFileSync(join(PACKAGE_DIR, 'node_modules/@threadplane/langgraph/package.json'), 'utf8')) as { version: string };
  return manifest.version;
}

main().then(
  (code) => process.exit(code),
  (error: unknown) => {
    console.error(error);
    process.exit(1);
  },
);
