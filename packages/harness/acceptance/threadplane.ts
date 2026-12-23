/**
 * Acceptance: a REAL Threadplane build's `threadplane:devtools` reports reach the extension's
 * service worker, every one, in order, unchanged.
 *
 *   pnpm --filter ag-ui-harness acceptance:threadplane [<threadplane-dir>]
 *
 * The Threadplane checkout comes from argv[2], else THREADPLANE_DIR, else ~/repos/angular-agent-framework. It is
 * only READ: its built `dist/libs/*` packages are bundled (not its sources), and its node_modules
 * supply Angular, React, rxjs and @ag-ui/client. Needs `pnpm --filter ag-ui-devtools build` first.
 *
 * Steps: esbuild-bundle the pages into a temp dir, serve them on `http://localhost:<port>/` (the
 * localhost family is captured without a grant), load `threadplane-page.ts` in Chromium with the
 * built extension, wait for the page's runs to finish, then compare the reports the page heard
 * itself with the reports the worker holds (`__AGUI_DT_TEST__.signals()`).
 *
 * WHAT CARRIES THE REPORTS. Each page writes its agents as an app does: `createSession` spreads the
 * context the framework hands it, and says nothing of development tools. So the check fails, with
 * no reports at all, if the context stops carrying them. LangGraph sessions report `v: 1`, AG-UI
 * ones `v: 2`. Each agent also switches threads between its two runs, which replaces its session:
 * the transport must see both threads, and the reports on both sides must be one agent's.
 *
 * THE RUN SIMULATOR (§14.4, cacheplane/threadplane#1204). Then, per adapter: turn Developer mode on
 * for the page's origin through the worker hook (the panel's switch), arm the extension's OWN
 * Interrupt (approval) template through the hook's `arm` (the panel's Arm button), submit on an
 * agent whose transport is a real network one, and hold: the hook acks `armed` → `consumed` run 0,
 * the agent shows the template's interrupt, a resume acks `consumed` run 1 and completes the run —
 * with ZERO requests to the agent endpoints (a Playwright request listener and the server both
 * count) — and the Signals reports the scripted runs produce reach the worker like any others. One
 * unarmed submit per adapter afterwards must make a request, so the zero is not vacuous.
 *
 * REACT. `threadplane-react-page.ts` puts an AG-UI session under `@threadplane/react`'s provider and
 * goes through the same arm cycle. React has its own development tools, so Angular says nothing of it.
 *
 * THE UI INSPECTOR (§14.5, cacheplane/threadplane#1215). Last, on a fresh page and a cleared buffer:
 * `threadplane-render-page.ts` runs one AG-UI run over a real network transport against this server's
 * `POST /genui` (two assistant messages: an A2UI surface and a json-render spec, each with one
 * component type the basic catalog lacks, and a child under it), then renders both through
 * `<a2ui-surface>` and `<chat-generative-ui>`. Asserted: the worker holds every render report the
 * page heard, for both surface ids; the unknown element is `unresolved`, its child `hidden` or, on
 * the A2UI surface, not there, the rest `mounted`; and the extension's own UI-tab model
 * (`buildUiModel`, over the captured records, requests, runs and those reports) badges the unknown
 * element and its child, and nothing else. The wire checks alone (no
 * reports — an imported capture) agree for the A2UI surface against the inferred basic catalog; a
 * json-render spec carries no catalog on the wire, so without the report every node reads rendered.
 *
 * BUILDING THREADPLANE. When a package in `LIBS` has no `dist/libs/<package>`, or one older than any of
 * its source files, the packages are built with the checkout's own Nx. The
 * checkout's `git status --porcelain` is read before and after and must not change: the build
 * writes only `dist/` (ignored), and this script never writes anywhere else in it.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createRequire } from 'node:module';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { build, type Plugin } from 'esbuild';

import { isRenderReport, type RenderDevtoolsReport } from '@devtools/core/signals/render-report';
import type { ThreadplaneDevtoolsReport, ThreadplaneReportVersion } from '@devtools/core/signals/report';
import { isThreadplaneReport } from '@devtools/core/signals/report';
import { parseArmCommand, type Ack } from '@devtools/core/simulate/commands';
import { armCommand, templateScript } from '@devtools/core/simulate/templates';
import { buildUiModel, NODE_STATE_LABEL, type UiNode, type UiSurface } from '@devtools/panel/tabs/ui/ui-model';

import type { BrowserContext, Page } from '@playwright/test';

import {
  clearCapture,
  launchWithExtension,
  readCapture,
  readSettledCapture,
  reconstruct,
  simulator,
  tabIdOf,
} from '../e2e/fixtures.js';
import type { AcceptanceWindow, SimAdapter, SimResult, ThreadSwitch } from './page-support.js';

const here = dirname(fileURLToPath(import.meta.url));
const threadplane = resolve(
  process.argv[2] ??
    process.env.THREADPLANE_DIR ??
    // The same default as `verify:threadplane`. `bundle()` says so if the checkout is too old.
    join(homedir(), 'repos/angular-agent-framework'),
);
const distLibs = join(threadplane, 'dist/libs');
// Outside the package: ESLint's flat config does not read .gitignore, and would lint the bundle.
const outDir = mkdtempSync(join(tmpdir(), 'threadplane-acceptance-'));

type Pair = [string, string[]];

/**
 * What one run of each page script reports. Both runs of an agent stream the same events, on
 * different threads, so both report the same.
 *
 * Three things in the scripts report nothing, and that is part of what is pinned: AG-UI's `CUSTOM`
 * event and LangGraph's `updates` change no field a report can name, and a tool call is withheld
 * from the snapshot until its arguments parse, so it first shows at `TOOL_CALL_ARGS`.
 */
const EXPECTED: Record<SimAdapter, Pair[]> = {
  'ag-ui': [
    ['run:start', ['messages', 'status']],
    ['TEXT_MESSAGE_CONTENT', ['messages']],
    ['STATE_SNAPSHOT', ['state']],
    ['STATE_DELTA', ['state']],
    ['TOOL_CALL_ARGS', ['messages', 'toolCalls']],
    ['run:end', ['messages', 'status', 'toolCalls']],
  ],
  // `history` is the session reading its thread before the run, once per session.
  langgraph: [
    ['history', ['history']],
    ['run:start', ['status', 'messages']],
    ['messages', ['messages']],
    ['custom', ['custom']],
    ['values', ['values', 'messages']],
    ['run:end', ['status', 'messages']],
  ],
};

/**
 * The BUILT file behind `@threadplane/<pkg>[/<sub>]`: what the package's own `exports` in
 * `dist/libs/<pkg>` names. Nothing else is reachable, so a page here imports only what an app can.
 */
function distFile(specifier: string): string {
  const [, pkg = '', ...rest] = specifier.split('/');
  const root = join(distLibs, pkg);
  const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
    exports?: Record<string, string | { import?: string; default?: string }>;
  };
  const key = rest.length ? `./${rest.join('/')}` : '.';
  const entry = manifest.exports?.[key];
  const target = typeof entry === 'string' ? entry : (entry?.import ?? entry?.default);
  if (!target) throw new Error(`${specifier}: no export ${key} in ${root}/package.json`);
  return join(root, target);
}

/**
 * Resolves `@threadplane/*` to the built packages (their symlinks in node_modules point at the
 * sources), and each package's `#development-install` import to its own built collector stub.
 */
function threadplaneDist(): Plugin {
  return {
    name: 'threadplane-dist',
    setup(b) {
      b.onResolve({ filter: /^@threadplane\// }, (args) => ({ path: distFile(args.path) }));
      b.onResolve({ filter: /^#development-install$/ }, (args) => {
        const pkg = args.importer.slice(distLibs.length + 1).split('/')[0] ?? '';
        return { path: join(distLibs, pkg, '.install-collector/development-install.mjs') };
      });
    },
  };
}

/** The packages the pages import, and the two those are built on. */
const LIBS = ['angular', 'ag-ui', 'langgraph', 'core', 'a2ui', 'react', 'content', 'telemetry'] as const;

/** When a package was last built, or 0 when it is not. */
function builtAt(pkg: string): number {
  try {
    return statSync(distFile(`@threadplane/${pkg}`)).mtimeMs;
  } catch {
    return 0;
  }
}

/**
 * The newest modification time of any source file of `pkg`. Git lists them: a package keeps its
 * entry points in folders of their own (`libs/angular/{src,chat,a2ui,render,…}`), beside generated
 * and installed files that say nothing about staleness. `-o` counts a file not added yet.
 */
function sourcesChangedAt(pkg: string): number {
  const files = execFileSync('git', ['ls-files', '-co', '--exclude-standard', '--', `libs/${pkg}`], {
    cwd: threadplane,
    encoding: 'utf8',
  });
  return files
    .split('\n')
    .map((file) => join(threadplane, file))
    .filter((path) => path !== threadplane && existsSync(path))
    .reduce((newest, path) => Math.max(newest, statSync(path).mtimeMs), 0);
}

function gitStatus(): string {
  return execFileSync('git', ['status', '--porcelain'], { cwd: threadplane, encoding: 'utf8' });
}

/**
 * Build Threadplane's packages if any dist is missing or older than its sources. Nx has the last
 * word: a checkout gives unchanged files new times, and then it leaves `dist/` alone, so the same
 * package can be asked for again on the next run.
 */
function ensureThreadplaneBuilt(): void {
  const stale = LIBS.filter((pkg) => builtAt(pkg) < sourcesChangedAt(pkg));
  const before = gitStatus();
  console.log(`Threadplane git status before: ${before.trim() === '' ? 'clean' : `\n${before}`}`);
  if (stale.length > 0) {
    console.log(`Building Threadplane (${stale.join(', ')} missing or older than its sources)…`);
    execFileSync(join(threadplane, 'node_modules/.bin/nx'), ['run-many', '-t', 'build', '-p', LIBS.join(',')], {
      cwd: threadplane,
      stdio: ['ignore', 'ignore', 'inherit'],
      env: { ...process.env, NX_DAEMON: 'false', NX_NO_CLOUD: 'true' },
    });
  } else {
    console.log('Threadplane dist is up to date with its sources; not rebuilding.');
  }
  const after = gitStatus();
  console.log(`Threadplane git status after:  ${after.trim() === '' ? 'clean' : `\n${after}`}`);
  if (after !== before) throw new Error('building Threadplane changed its git status; refusing to go on.');
}

/** The browser entries, each served as `/<name>.js` and loaded by `/<name>.html`. */
const PAGES = ['threadplane-page', 'threadplane-react-page', 'threadplane-render-page'] as const;

/**
 * Runs Angular's linker over every partially compiled package, Angular's own and Threadplane's, as
 * the Angular CLI does. Left to link itself in the browser instead, a `@defer` block's component
 * never renders, and `<chat-generative-ui>` draws its view in one.
 *
 * Babel and the linker come from the checkout, so they match the Angular it builds with.
 */
async function angularLinker(): Promise<Plugin> {
  const fromThreadplane = createRequire(join(threadplane, 'package.json'));
  const { transformAsync } = fromThreadplane('@babel/core') as {
    transformAsync(code: string, options: object): Promise<{ code?: string | null } | null>;
  };
  const { default: linker } = (await import(
    pathToFileURL(fromThreadplane.resolve('@angular/compiler-cli/linker/babel')).href
  )) as { default: unknown };
  return {
    name: 'angular-linker',
    setup(b) {
      b.onLoad({ filter: /[\\/]fesm2022[\\/].*\.mjs$/ }, async ({ path }) => {
        const source = readFileSync(path, 'utf8');
        if (!source.includes('ɵɵngDeclare')) return undefined;
        const linked = await transformAsync(source, {
          filename: path,
          plugins: [[linker, { linkerJitMode: false }]],
          babelrc: false,
          configFile: false,
          compact: false,
        });
        if (linked?.code == null) throw new Error(`the Angular linker returned nothing for ${path}`);
        return { contents: linked.code, loader: 'js' as const };
      });
    },
  };
}

async function bundle(): Promise<void> {
  // Said here rather than left to an empty Signals tab: each names what an older build lacks.
  for (const [specifier, marker, what] of [
    ['@threadplane/angular', 'ɵcreateDevelopmentTools', 'hands a session no development tools'],
    ['@threadplane/angular', 'threadplane:devtools:arm', 'has no scripted runs'],
    ['@threadplane/angular/chat', 'createRenderDevtoolsReporter', 'has no render report'],
    ['@threadplane/react', 'AgentProvider', 'has no AgentProvider'],
  ] as const) {
    if (!readFileSync(distFile(specifier), 'utf8').includes(marker)) {
      throw new Error(`the built ${specifier} ${what}: this check needs a Threadplane newer than 0.5.0-rc.2, freshly built.`);
    }
  }
  await build({
    entryPoints: PAGES.map((page) => join(here, `${page}.ts`)),
    outdir: outDir,
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: 'es2022',
    sourcemap: 'inline',
    logLevel: 'warning',
    nodePaths: [join(threadplane, 'node_modules')],
    // No `define` for ngDevMode: development mode is Angular's default, as in `ng serve`.
    plugins: [threadplaneDist(), await angularLinker()],
  });
}

/** Requests that reached the server's agent endpoints — what a scripted run must never cause. */
const agentHits: string[] = [];
const isAgentPath = (path: string): boolean => /^\/(langgraph|agui)(\/|\?|$)/.test(path);

function serve(): Promise<Server> {
  const server = createServer((req, res) => {
    const [, name, kind] = /^\/([\w-]+)\.(html|js)$/.exec(req.url ?? '') ?? [];
    const page = PAGES.find((candidate) => candidate === name);
    if (page !== undefined && kind === 'js') {
      res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8' });
      res.end(readFileSync(join(outDir, `${page}.js`)));
    } else if (page !== undefined) {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(
        '<!doctype html><meta charset="utf-8"><title>Threadplane acceptance</title>' +
          `<body><script type="module" src="/${page}.js"></script>`,
      );
    } else if (req.url === '/genui' && req.method === 'POST') {
      genui(req, res);
    } else {
      if (isAgentPath(req.url ?? '')) agentHits.push(`${req.method ?? '?'} ${req.url ?? ''}`);
      res.writeHead(404).end();
    }
  });
  return new Promise((ok) => server.listen(0, 'localhost', () => ok(server)));
}

const pairs = (reports: ThreadplaneDevtoolsReport[]): Pair[] => reports.map((r) => [r.eventType, r.wrote]);

/* -------------------------------------------------------------------------- */
/* The UI inspector, against the real build                                     */
/* -------------------------------------------------------------------------- */

const BASIC_CATALOG_ID = 'https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json';

/** The A2UI surface: `chart` is a type the basic catalog lacks, `chartLabel` sits under it. */
const A2UI_LINES = [
  { version: '1.0', createSurface: { surfaceId: 'weekly-report', catalogId: BASIC_CATALOG_ID } },
  {
    version: '1.0',
    updateComponents: {
      surfaceId: 'weekly-report',
      components: [
        { id: 'root', component: 'Column', children: ['title', 'chart', 'footer'] },
        { id: 'title', component: 'Text', text: 'Weekly report' },
        { id: 'chart', component: 'Sparkline', children: ['chartLabel'], points: [3, 1, 4] },
        { id: 'chartLabel', component: 'Text', text: 'Signups' },
        { id: 'footer', component: 'Text', text: 'Generated by the agent' },
      ],
    },
  },
];

/** The json-render spec: `gauge` is unknown, `gaugeLabel` under it. */
const SPEC = {
  root: 'card',
  elements: {
    card: { type: 'Column', props: {}, children: ['heading', 'gauge'] },
    heading: { type: 'Text', props: { text: 'Totals' } },
    gauge: { type: 'Gauge', props: { value: 0.7 }, children: ['gaugeLabel'] },
    gaugeLabel: { type: 'Text', props: { text: '70%' } },
  },
};

/** What the app reports of each surface's elements. */
const EXPECTED_STATES: Record<string, Record<string, RenderDevtoolsReport['elements'][number]['state']>> = {
  // An A2UI 1.0 session resolves nothing under a type it does not know, so the app has no
  // `chartLabel` to report.
  'weekly-report': { root: 'mounted', title: 'mounted', chart: 'unresolved', footer: 'mounted' },
  'spec:card': { card: 'mounted', heading: 'mounted', gauge: 'unresolved', gaugeLabel: 'hidden' },
};
/**
 * The badge the UI tab shows on every node of the captured tree, `chartLabel` included: with the
 * app's report, and from the wire checks alone (an imported capture). Alone, the A2UI surface is
 * checked against the inferred basic catalog, so it reads the same; a json-render spec names no
 * catalog on the wire, so nothing can be called unknown and every node reads rendered.
 */
const EXPECTED_BADGES: Record<string, { reported: Record<string, string>; wireOnly: Record<string, string> }> = {
  'weekly-report': {
    reported: { root: 'rendered', title: 'rendered', chart: 'unknown type', chartLabel: 'not rendered', footer: 'rendered' },
    wireOnly: { root: 'rendered', title: 'rendered', chart: 'unknown type', chartLabel: 'not rendered', footer: 'rendered' },
  },
  'spec:card': {
    reported: { card: 'rendered', heading: 'rendered', gauge: 'unknown type', gaugeLabel: 'not rendered' },
    wireOnly: { card: 'rendered', heading: 'rendered', gauge: 'rendered', gaugeLabel: 'rendered' },
  },
};

/** `POST /genui`: one AG-UI run streaming the two assistant messages, echoing the request's ids. */
function genui(req: IncomingMessage, res: ServerResponse): void {
  let body = '';
  req.on('data', (chunk: Buffer) => (body += chunk.toString('utf8')));
  req.on('end', () => {
    let input: { threadId?: string; runId?: string } = {};
    try {
      input = JSON.parse(body) as typeof input;
    } catch {
      // A body that is not JSON still gets a run; the ids fall back below.
    }
    const threadId = input.threadId ?? 'thread-genui';
    const runId = input.runId ?? 'run-genui';
    const a2ui = `---a2ui_JSON---\n${A2UI_LINES.map((line) => JSON.stringify(line)).join('\n')}\n`;
    const spec = JSON.stringify(SPEC);
    const half = Math.floor(a2ui.length / 2);
    const events = [
      { type: 'RUN_STARTED', threadId, runId },
      { type: 'TEXT_MESSAGE_START', messageId: 'm-a2ui', role: 'assistant' },
      { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm-a2ui', delta: a2ui.slice(0, half) },
      { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm-a2ui', delta: a2ui.slice(half) },
      { type: 'TEXT_MESSAGE_END', messageId: 'm-a2ui' },
      { type: 'TEXT_MESSAGE_START', messageId: 'm-spec', role: 'assistant' },
      { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm-spec', delta: spec },
      { type: 'TEXT_MESSAGE_END', messageId: 'm-spec' },
      { type: 'RUN_FINISHED', threadId, runId },
    ];
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
    res.end(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''));
  });
}

/** `id → badge` over a drawn tree, depth first. */
function badgesOf(node: UiNode | undefined, out: Record<string, string> = {}): Record<string, string> {
  if (node === undefined) return out;
  if (node.state !== undefined && !(node.id in out)) out[node.id] = NODE_STATE_LABEL[node.state];
  for (const child of node.children) badgesOf(child, out);
  return out;
}

function surfaceIn(model: ReturnType<typeof buildUiModel>, id: string): UiSurface | undefined {
  return model.groups.flatMap((group) => group.surfaces).find((view) => view.surface.id === id);
}

async function uiInspector(ctx: BrowserContext, origin: string, failures: string[]): Promise<void> {
  const fail = (message: string): void => {
    failures.push(`UI inspector: ${message}`);
  };
  await clearCapture(ctx);
  const page = await ctx.newPage();
  const pageErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  await page.goto(`${origin}/threadplane-render-page.html`);
  await page.waitForFunction(() => (window as { __TP_DONE__?: boolean }).__TP_DONE__ === true, null, { timeout: 30_000 });
  const { dispatched, error, messages } = await page.evaluate(() => {
    const w = window as unknown as { __TP_RENDERS__: unknown[]; __TP_ERROR__?: string; __TP_MESSAGES__?: string[] };
    return { dispatched: w.__TP_RENDERS__, error: w.__TP_ERROR__, messages: w.__TP_MESSAGES__ ?? [] };
  });
  if (error) fail(`the page threw: ${error}`);
  if (pageErrors.length) fail(`page errors: ${pageErrors.join(' | ')}`);
  console.log(`\nUI inspector: the agent's messages (${String(messages.length)}): ${messages.map((m) => JSON.stringify(m.slice(0, 40))).join(', ')}`);

  const invalid = dispatched.filter((report) => !isRenderReport(report));
  for (const report of invalid) fail(`rejected by isRenderReport: ${JSON.stringify(report)}`);
  const reports = dispatched.filter(isRenderReport);

  // Poll until the worker holds as many as the page heard; the bound only matters if broken.
  const deadline = Date.now() + 15_000;
  let held = (await readCapture(ctx)).renders;
  while (held.reports.length < dispatched.length && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 25));
    held = (await readCapture(ctx)).renders;
  }
  console.log(`Render reports dispatched by the page: ${String(dispatched.length)}; held by the worker: ${String(held.reports.length)} (ring dropped ${String(held.droppedBefore)})`);
  if (!isDeepStrictEqual(held.reports, dispatched)) fail('the worker’s render reports differ from the page’s');

  for (const [surface, expected] of Object.entries(EXPECTED_STATES)) {
    const latest = reports.filter((report) => report.surface === surface).at(-1);
    if (latest === undefined) {
      fail(`no render report for surface ${surface}`);
      continue;
    }
    const states = Object.fromEntries(latest.elements.map((element) => [element.key, element.state]));
    console.log(`  #${String(latest.seq)} ${surface.padEnd(14)} registry ${String(latest.registry.length)} names; ${JSON.stringify(states)}`);
    if (!isDeepStrictEqual(states, expected)) fail(`${surface} element states differ:\n  expected ${JSON.stringify(expected)}\n  actual   ${JSON.stringify(states)}`);
  }

  // The panel's own model over what the worker captured: the UI tab's badges.
  const capture = await readSettledCapture(ctx, { connections: 1 });
  const { runs } = reconstruct(capture);
  const input = { records: capture.records, requests: capture.requests, runs };
  const live = buildUiModel({ ...input, renders: capture.renders.reports }, null);
  const wireOnly = buildUiModel({ ...input, renders: [] }, null);
  console.log(`Captured: ${String(capture.records.length)} records, ${String(runs.length)} run(s); UI tab surfaces: ${JSON.stringify(live.groups.flatMap((g) => g.surfaces.map((v) => v.surface.id)))}`);
  for (const [surface, expected] of Object.entries(EXPECTED_BADGES)) {
    for (const [name, model, source, wanted] of [
      ['with the report', live, 'app', expected.reported],
      ['wire checks only', wireOnly, 'checks', expected.wireOnly],
    ] as const) {
      const view = surfaceIn(model, surface);
      if (view === undefined) {
        fail(`the UI tab model (${name}) has no surface ${surface}`);
        continue;
      }
      const badges = badgesOf(view.tree);
      const findings = view.findings.map((finding) => `${finding.code}/${finding.basis}/${finding.componentId ?? '-'}`);
      console.log(`  UI tab, ${name.padEnd(16)} ${surface.padEnd(14)} states from ${view.stateSource}, catalog ${view.catalog?.source ?? 'none'} (${view.catalog?.basis ?? '-'}): ${JSON.stringify(badges)}`);
      console.log(`  ${''.padEnd(24)}findings ${JSON.stringify(findings)}`);
      if (view.stateSource !== source) fail(`${surface} (${name}): node states came from ${view.stateSource}, expected ${source}`);
      if (!isDeepStrictEqual(badges, wanted)) fail(`${surface} (${name}) badges differ:\n  expected ${JSON.stringify(wanted)}\n  actual   ${JSON.stringify(badges)}`);
    }
    const report = surfaceIn(live, surface);
    if (report?.catalog?.source !== 'registry' || report.catalog.basis !== 'exact') {
      fail(`${surface}: the reported registry did not become the surface's exact catalog`);
    }
  }
  await page.close();
}

/* -------------------------------------------------------------------------- */
/* The run simulator, against the real build                                    */
/* -------------------------------------------------------------------------- */


/** The acks the worker holds for `armId`, once one in `state` (with `run`, if given) is among them. */
async function waitForAck(ctx: BrowserContext, armId: string, state: Ack['state'], run?: number): Promise<Ack[]> {
  const mine = async (): Promise<Ack[]> => (await simulator.acks(ctx)).filter((ack) => ack.armId === armId);
  const deadline = Date.now() + 15_000;
  let acks = await mine();
  while (!acks.some((ack) => ack.state === state && ack.run === run) && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 25));
    acks = await mine();
  }
  return acks;
}

const QUESTION = 'Send the refund of $42 to the customer?';
const DONE = 'Approved — the refund has been sent.';

/** Runs one command on the page's simulator agent, as the app's own composer or approval card would. */
function drive(page: Page, adapter: SimAdapter, command: { submit: string } | { resume: unknown }): Promise<SimResult> {
  return page.evaluate(
    ({ adapter, command }) => {
      const sim = (window as unknown as AcceptanceWindow).__TP_SIM__;
      if (sim === undefined) throw new Error('the page has no simulator agents');
      return 'submit' in command ? sim.submit(adapter, command.submit) : sim.resume(adapter, command.resume);
    },
    { adapter, command },
  );
}

async function simulate(
  ctx: BrowserContext,
  who: string,
  page: Page,
  tabId: number,
  adapter: SimAdapter,
  requests: string[],
  failures: string[],
): Promise<void> {
  const fail = (message: string): void => {
    failures.push(`${who}, simulator (${adapter}): ${message}`);
  };
  const armId = `acceptance-${adapter}-${String(Date.now())}`;
  // The extension's own template — what the Simulate tab arms for "Interrupt (approval)".
  const command = armCommand(armId, templateScript(adapter, 'interrupt'));
  if (!parseArmCommand(command).ok) fail('the extension’s own interrupt template does not validate');
  const requestsBefore = requests.length;
  const hitsBefore = agentHits.length;

  const dispatch = await simulator.arm(ctx, tabId, command);
  console.log(`\n${who}, ${adapter}: arm ${armId} → ${JSON.stringify(dispatch)}`);
  if (dispatch?.outcome !== 'dispatched') fail(`the arm was not dispatched: ${JSON.stringify(dispatch)}`);
  let acks = await waitForAck(ctx, armId, 'armed');
  console.log(`  acks after arm:    ${JSON.stringify(acks)}`);

  const first = await drive(page, adapter, { submit: 'Refund order 1234.' });
  acks = await waitForAck(ctx, armId, 'consumed', 0);
  console.log(`  acks after submit: ${JSON.stringify(acks)}`);
  console.log(`  agent after submit: outcome=${String(first.outcome)} status=${first.status} interrupts=${JSON.stringify(first.interrupts)} error=${String(first.error)}`);
  console.log(`                      messages=${JSON.stringify(first.messages)}`);
  if (first.threw !== null) fail(`submit threw: ${first.threw}`);
  if (first.error !== null) fail(`the agent errored after run 0: ${first.error}`);
  if (first.interrupts.length !== 1) fail(`expected one interrupt after run 0: ${JSON.stringify(first.interrupts)}`);
  else if (!JSON.stringify(first.interrupts).includes(QUESTION)) fail(`the interrupt does not carry the template's question: ${JSON.stringify(first.interrupts)}`);

  const second = await drive(page, adapter, { resume: { approved: true } });
  acks = await waitForAck(ctx, armId, 'consumed', 1);
  console.log(`  acks after resume: ${JSON.stringify(acks)}`);
  console.log(`  agent after resume: outcome=${String(second.outcome)} status=${second.status} interrupts=${JSON.stringify(second.interrupts)} error=${String(second.error)}`);
  console.log(`                      messages=${JSON.stringify(second.messages)}`);
  if (second.threw !== null) fail(`resume threw: ${second.threw}`);
  if (second.error !== null) fail(`the agent errored after run 1: ${second.error}`);
  if (second.interrupts.length > 0) fail(`the interrupt is still pending after the resume: ${JSON.stringify(second.interrupts)}`);
  if (second.status !== 'idle') fail(`the run did not complete: status ${second.status}`);
  if (second.messages.at(-1) !== DONE) fail(`the last message is not the template's answer: ${JSON.stringify(second.messages.at(-1))}`);

  const expected: Ack[] = [
    { v: 1, armId, state: 'armed' },
    { v: 1, armId, state: 'consumed', run: 0 },
    { v: 1, armId, state: 'consumed', run: 1 },
  ];
  if (!isDeepStrictEqual(acks, expected)) fail(`acks differ:\n  expected ${JSON.stringify(expected)}\n  actual   ${JSON.stringify(acks)}`);

  const madeRequests = requests.slice(requestsBefore);
  const madeHits = agentHits.slice(hitsBefore);
  console.log(`  agent-endpoint requests during the scripted runs: browser ${String(madeRequests.length)}, server ${String(madeHits.length)}`);
  if (madeRequests.length > 0 || madeHits.length > 0) {
    fail(`the scripted runs reached the network: ${JSON.stringify([...madeRequests, ...madeHits])}`);
  }
}

/** One UNARMED submit per adapter must reach the network — proof the zero above can fail. */
async function controlRequests(who: string, page: Page, adapters: readonly SimAdapter[], requests: string[], failures: string[]): Promise<void> {
  for (const adapter of adapters) {
    const before = requests.length;
    const hitsBefore = agentHits.length;
    await drive(page, adapter, { submit: 'unarmed' });
    const made = requests.slice(before);
    const hits = agentHits.slice(hitsBefore);
    console.log(`\n${who}, control (${adapter}, unarmed): browser ${String(made.length)} request(s), server ${String(hits.length)} hit(s): ${JSON.stringify(made)}`);
    // Both counters, because the zero is claimed of both.
    if (made.length === 0 || hits.length === 0) {
      failures.push(`${who}, control (${adapter}): an unarmed submit reached the browser listener ${String(made.length)} and the server ${String(hits.length)} times, so the zero proves nothing`);
    }
  }
}

/* -------------------------------------------------------------------------- */
/* The reports, against the real build                                         */
/* -------------------------------------------------------------------------- */

/** The report version each adapter's sessions send (`core/signals/report.ts`). */
const VERSION: Record<SimAdapter, ThreadplaneReportVersion> = { langgraph: 1, 'ag-ui': 2 };

interface OpenPage {
  page: Page;
  tabId: number;
  /** Every request the page makes to an agent endpoint, from the browser's side. */
  requests: string[];
  pageErrors: string[];
}

/** Loads one of the pages and waits for its script to finish. */
async function openPage(ctx: BrowserContext, origin: string, name: (typeof PAGES)[number], failures: string[]): Promise<OpenPage> {
  const page = await ctx.newPage();
  const pageErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  const requests: string[] = [];
  page.on('request', (request) => {
    if (isAgentPath(new URL(request.url()).pathname)) requests.push(`${request.method()} ${request.url()}`);
  });
  await page.goto(`${origin}/${name}.html`);
  await page.waitForFunction(() => (window as unknown as AcceptanceWindow).__TP_DONE__ === true, null, { timeout: 30_000 });
  const error = await page.evaluate(() => (window as unknown as AcceptanceWindow).__TP_ERROR__);
  if (error) failures.push(`${name}: the page's script threw: ${error}`);
  if (pageErrors.length) failures.push(`${name}: page errors: ${pageErrors.join(' | ')}`);
  return { page, tabId: await tabIdOf(ctx, page), requests, pageErrors };
}

/**
 * Every report the page has heard, once the worker holds as many. Fails unless the two are the same
 * reports in the same order, and each is one the extension accepts.
 */
async function reportsHeldFor(ctx: BrowserContext, page: Page, when: string, failures: string[]): Promise<ThreadplaneDevtoolsReport[]> {
  const dispatched = await page.evaluate(() => (window as unknown as AcceptanceWindow).__TP_REPORTS__);
  // The bound only matters if broken.
  const deadline = Date.now() + 15_000;
  let held = (await readCapture(ctx)).signals;
  while (held.reports.length < dispatched.length && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 25));
    held = (await readCapture(ctx)).signals;
  }
  console.log(`\n${when}: dispatched by the page ${String(dispatched.length)}, held by the worker ${String(held.reports.length)} (ring dropped ${String(held.droppedBefore)})`);
  for (const report of dispatched) {
    if (!isThreadplaneReport(report)) failures.push(`${when}: rejected by isThreadplaneReport: ${JSON.stringify(report)}`);
  }
  if (!isDeepStrictEqual(held.reports, dispatched)) {
    failures.push(
      `${when}: the worker's reports differ from the page's: dispatched ${String(dispatched.length)}, ` +
        `held ${String(held.reports.length)}, ring dropped ${String(held.droppedBefore)}`,
    );
  }
  return dispatched.filter(isThreadplaneReport);
}

/** One agent's stream: some reports, all of its adapter's version, one agent id, `seq` 1..n. */
function checkOneAgent(who: string, adapter: SimAdapter, reports: ThreadplaneDevtoolsReport[], failures: string[]): void {
  if (reports.length === 0) {
    failures.push(`${who}: no reports at all — were the development tools handed to the session?`);
    return;
  }
  const versions = [...new Set(reports.map((r) => r.v))];
  if (!isDeepStrictEqual(versions, [VERSION[adapter]])) {
    failures.push(`${who}: expected every report at v ${String(VERSION[adapter])}, got ${versions.join(', ')}`);
  }
  if (new Set(reports.map((r) => r.agent)).size !== 1) failures.push(`${who}: expected one agent id`);
  const seqs = reports.map((r) => r.seq);
  if (!isDeepStrictEqual(seqs, seqs.map((_, i) => i + 1))) failures.push(`${who}: seqs not 1..n: ${seqs.join(',')}`);
}

/**
 * One agent's reports on both sides of its thread switch: the runs went to two threads, each side
 * reported exactly what its run writes, and the whole is still one agent.
 */
function checkSwitchedAgent(adapter: SimAdapter, all: ThreadplaneDevtoolsReport[], switches: ThreadSwitch[], failures: string[]): void {
  const mine = all.filter((r) => r.adapter === adapter);
  checkOneAgent(adapter, adapter, mine, failures);
  const moved = switches.filter((s) => s.adapter === adapter);
  const [change] = moved;
  if (moved.length !== 1 || change === undefined || change.from === change.to) {
    failures.push(`${adapter}: expected one switch between two threads, got ${JSON.stringify(moved)}`);
    return;
  }
  // The transport saw both threads: `switchThread` alone could be a relabelled signal.
  if (!isDeepStrictEqual(change.servedThreads, [change.from, change.to])) {
    failures.push(`${adapter}: the runs were served on ${JSON.stringify(change.servedThreads)}, expected ${JSON.stringify([change.from, change.to])}`);
  }
  const sides = [
    [String(change.from), all.slice(0, change.reportsBefore)],
    [String(change.to), all.slice(change.reportsBefore)],
  ] as const;
  for (const [thread, side] of sides) {
    const reports = side.filter((r) => r.adapter === adapter);
    console.log(`\n${adapter} on ${thread}: ${String(reports.length)} reports, v ${[...new Set(reports.map((r) => r.v))].join(', ')}, agent ${[...new Set(reports.map((r) => r.agent.slice(0, 8)))].join(', ')}`);
    for (const r of reports) console.log(`  #${String(r.seq).padStart(2)} ${r.eventType.padEnd(22)} ${JSON.stringify(r.wrote)}`);
    if (!isDeepStrictEqual(pairs(reports), EXPECTED[adapter])) {
      failures.push(`${adapter} on ${thread}: [eventType, wrote] differs:\n` +
        `  expected ${JSON.stringify(EXPECTED[adapter])}\n  actual   ${JSON.stringify(pairs(reports))}`);
    }
  }
}

/** Arms and drives each adapter's simulator agent, then checks its reports and the control submit. */
async function simulatorPhase(
  ctx: BrowserContext,
  who: string,
  { page, tabId, requests, pageErrors }: OpenPage,
  adapters: readonly SimAdapter[],
  heardBefore: number,
  failures: string[],
): Promise<void> {
  for (const adapter of adapters) await simulate(ctx, who, page, tabId, adapter, requests, failures);
  // A scripted run goes through the session's real code, so it reports like any run. Read before
  // the control submits, which report too.
  const all = await reportsHeldFor(ctx, page, `${who}, after the scripted runs`, failures);
  for (const adapter of adapters) {
    const scripted = all.slice(heardBefore).filter((r) => r.adapter === adapter);
    console.log(`  ${adapter}: ${String(scripted.length)} reports from the scripted runs: ${scripted.map((r) => r.eventType).join(', ')}`);
    checkOneAgent(`${who}, ${adapter} scripted`, adapter, scripted, failures);
  }
  await controlRequests(who, page, adapters, requests, failures);
  if (pageErrors.length) failures.push(`${who}: page errors after the simulator: ${pageErrors.join(' | ')}`);
}

async function main(): Promise<void> {
  console.log(`Threadplane: ${threadplane}`);
  ensureThreadplaneBuilt();
  await bundle();
  const server = await serve();
  const origin = `http://localhost:${String((server.address() as AddressInfo).port)}`;
  const { ctx } = await launchWithExtension();
  const failures: string[] = [];
  try {
    await clearCapture(ctx);
    const enabled = await simulator.setDeveloperMode(ctx, origin, true);
    console.log(`Developer mode for ${origin}: ${String(enabled)}`);
    if (!enabled) failures.push('Developer mode could not be turned on for the harness origin');

    const angular = await openPage(ctx, origin, 'threadplane-page', failures);
    const reports = await reportsHeldFor(ctx, angular.page, 'Angular, two runs per adapter', failures);
    const switches = await angular.page.evaluate(() => (window as unknown as AcceptanceWindow).__TP_SWITCHES__);
    for (const adapter of ['ag-ui', 'langgraph'] as const) checkSwitchedAgent(adapter, reports, switches, failures);
    if (new Set(reports.map((r) => r.agent)).size !== 2) failures.push('the AG-UI and the LangGraph agent do not have two agent ids');
    await simulatorPhase(ctx, 'Angular', angular, ['langgraph', 'ag-ui'], reports.length, failures);
    await angular.page.close();

    await clearCapture(ctx);
    const react = await openPage(ctx, origin, 'threadplane-react-page', failures);
    await simulatorPhase(ctx, 'React', react, ['ag-ui'], 0, failures);
    await react.page.close();

    // The UI inspector, on its own page and a cleared buffer.
    await uiInspector(ctx, origin, failures);
  } finally {
    await ctx.close();
    await new Promise((r) => server.close(r));
    rmSync(outDir, { recursive: true, force: true });
  }
  if (failures.length) {
    console.error(`\nFAIL\n- ${failures.join('\n- ')}`);
    process.exitCode = 1;
  } else {
    console.log('\nPASS: every report the real Threadplane build dispatched reached the worker, in order, unchanged: LangGraph’s at v 1, AG-UI’s at v 2, one agent id each across a thread switch.');
    console.log('PASS: the extension’s interrupt templates scripted both adapters in Angular, and AG-UI in React, through armed → consumed 0 → interrupt → resume → consumed 1 → idle, with no agent-endpoint request.');
    console.log('PASS: the real build’s render reports reached the worker for both surfaces (the unknown type → unresolved, the rest → mounted), and the UI tab’s model badges that type and its child; from the wire alone, the A2UI surface reads the same against the inferred basic catalog.');
  }
}

await main();
