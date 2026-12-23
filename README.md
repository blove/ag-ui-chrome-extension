# AG-UI DevTools

A Chrome DevTools extension that captures, decodes, validates, and replays
[AG-UI](https://github.com/ag-ui-protocol/ag-ui) event streams from any page — no SDK, no code
change, no license key.

AG-UI is an event protocol over SSE. When a run misbehaves, the network tab shows you an opaque
`text/event-stream` and `console.log` shows you what the app _thinks_ happened. This tool shows you
the wire: every event in order, grouped into runs, with the protocol violations named and located.

## Status

**On the [Chrome Web Store](https://chromewebstore.google.com/detail/ag-ui-devtools/bfdacpjjmapclfedhocdbogihggpnkob).**
Each version is reviewed by Google first, so the store can be a version behind the latest
[GitHub release](https://github.com/blove/ag-ui-chrome-extension/releases).

Capture works end to end: `src/inject/` patches `fetch`, `XMLHttpRequest`, and `EventSource` in the
page's own world, tees the SSE bodies, and relays them across the world boundary to a service-worker
ring buffer that the panel reads live. All eight panel tabs are real — **Timeline**, **Runs**,
**State**, **Messages**, **UI**, **Signals**, **Simulate**, **Session** — with protocol issues annotated inline and a
toolbar issue count that doubles as a filter. **Signals** shows, for a Threadplane app running in
development mode, which of its agent's signals each event wrote — names and timing reported by the
app's own dev-only hook (cacheplane/threadplane#1203, first shipped in Threadplane 0.3.4), never values; a column click finds
the event's wire frame in Timeline. Some later Threadplane versions send no reports; the table in
[`packages/harness/README.md`](packages/harness/README.md) says which. **Simulate** scripts the next agent run of a Threadplane
development build — an interrupt for approval, a subagent handoff, a malformed event, or a captured
run replayed — so approval UI can be exercised with no model call; the app's own code paths run it.
It needs Developer mode, a per-origin switch that is off by default, and the app-side hook
(cacheplane/threadplane#1204, first shipped in 0.3.4); it reaches the top frame only. **UI**
lists every generative-UI surface in a capture — A2UI and json-render from Threadplane, A2UI from
CopilotKit's middleware — as a component tree per run, each node badged rendered / fallback / not
rendered / unknown type, with catalog findings (exact against a catalog the app advertised, inferred
against the A2UI basic catalog); a Threadplane development build's render report — names and states
only (cacheplane/threadplane#1215, first shipped in 0.3.4) — makes the node states the app's
own. Captures export and re-import as `.agui.jsonl`, redacted or not.
A LangGraph Platform capture also exports as a ready-to-run Threadplane test — Export →
**Download Threadplane test (.spec.ts)** replays it through a real `@threadplane/langgraph` session
on `MockAgentTransport`, and passes as generated; edit an assertion and it becomes a regression
test. It runs with Vitest in an Angular or a React app, and needs Threadplane 0.4 or later.
On a page backed by a CopilotKit runtime, Session also names the runtime's version, its mode and the
agents it reports, read passively from the `/info` response the page's own client fetches when it
connects — so the agent list is there before any run. Most AG-UI apps have no CopilotKit runtime and
never make that request, and Session says so without implying anything is wrong.
The toolbar icon lights per tab once a page speaks AG-UI (`AG`), LangGraph Platform (`LG`) or both
(`A+L`), and its tooltip names the stack — on origins the capture layer runs on (localhost and the
origins you enabled) only; other SSE traffic leaves it dark.

Underneath, `core/` is Chrome-free and runs under Node: the generated event table and shape
checking, the incremental SSE frame parser, connection detection, chunk expansion, the run model,
the validator rules, run metrics, the RFC 6902 JSON Patch state timeline, and the `.agui.jsonl`
codec with redaction. Unit tests sit beside the sources, and a Playwright harness drives the
extension in a real browser against real sockets.

## Privacy

The tool sits on the wire where prompts and completions flow, so its posture is non-negotiable:

- **No egress.** No `host_permissions` for any remote origin, no fetch from the service worker or
  the panel, no telemetry, no update pings, no crash reporting. Verifiable by reading
  `packages/devtools/dist/manifest.json`: no `debugger` permission, no `webRequest`, no static host
  permissions — only `optional_host_permissions`, which the user grants per origin.
  `pnpm verify:build` asserts all of that against the built artifact.
- **Opt-in per origin.** The extension ships inert. `localhost`, `127.0.0.1`, and `0.0.0.0` are the
  only statically registered content-script matches; any other origin is designed to take one click
  and a reload, registered at runtime via `chrome.scripting.registerContentScripts`.
- **No persistence by default.** Capture is designed to live in memory with a
  `chrome.storage.session` mirror that Chrome clears on browser close. No captured data touches disk
  unless you export.
- **Headers are never captured** except `content-type`. `Authorization` and cookies are never read,
  never stored, never exported.
- **Redaction on export is opt-in, and off by default.** Message text, reasoning content, tool
  arguments, tool results, and state values can each be replaced with `«redacted: 412 chars»`;
  structure, types, ordering, sizes, and timings survive, which is what a protocol bug report
  actually needs, and the export header records exactly what was redacted. Until you select a
  group the control reads **Export (unredacted)** and the file carries the real content of the
  streams you captured — so treat a capture you are about to share the way you would treat the
  conversation it came from. Selecting every group still leaves what the *developer* wrote rather
  than what the *user* typed: ids, paths, tool names and schemas, LangGraph node names and run
  settings, any `/info` agent metadata, and — on a stream whose frames carry their own SSE
  `event:` name, including LangGraph Platform's subgraph namespaces — that name. Content no one
  group owns, such as a custom event's value or a run's error message, is redacted as soon as any
  group is selected; [PRIVACY.md](PRIVACY.md) says exactly what survives.
- **Bounded memory.** The capture buffer caps at a configurable default of 5k events / 8 MB, oldest
  dropped.

The full policy, including how to verify each claim yourself, is in [PRIVACY.md](./PRIVACY.md).

## Development

Requires Node 22+ and pnpm 10. `pnpm icons` and `pnpm screenshot:panel` drive a real headless
Chromium and need it installed once, after `pnpm install`:
`pnpm exec playwright install chromium-headless-shell`.

```bash
pnpm install          # install workspace dependencies
pnpm dev              # watch build for load-unpacked development
pnpm build            # production build → packages/devtools/dist/
pnpm test             # Vitest, node environment
pnpm typecheck        # tsc --noEmit
pnpm lint             # ESLint
pnpm verify:build     # assert dist/ is correct, and public/icons/ fresh (run after pnpm build)
pnpm screenshot:panel # render dist/ in a real browser and assert it is not blank
pnpm package          # → packages/devtools/ag-ui-devtools-<version>.zip
pnpm gen:events       # regenerate the AG-UI event table from @ag-ui/core
pnpm icons            # listing/icon.svg → public/icons/*.png (run BEFORE build)
pnpm listing:fixture  # regenerate the demo capture the screenshots use
pnpm listing:assets   # → packages/devtools/listing/out/*.png (run AFTER build)
pnpm verify:listing   # assert the store copy fits every CWS field limit
pnpm verify:threadplane [dir]  # run generated Threadplane specs on the published package, or on a checkout's build
```

`pnpm package` requires an existing `dist/`, so the release sequence is
`pnpm build && pnpm verify:build && pnpm package`. Packaging shells out to the platform `zip` CLI
(no extra dependency) and names the archive from `packages/devtools/package.json`'s version.

### Load unpacked

1. `pnpm build`
2. Open `chrome://extensions` and turn on **Developer mode**.
3. **Load unpacked** → select `packages/devtools/dist`.
4. Open DevTools on any `http://localhost` page; the **AG-UI** panel is in the tab strip (behind
   the `»` overflow if the strip is full).

Chrome 111+ is required: the manifest declares a `world: 'MAIN'` content script, which older Chrome
silently ignores.

### Store listing assets

Everything the Chrome Web Store form needs is generated from the build, in this order — icons are
*source* (Vite copies `public/` into `dist/`), screenshots read `dist/`, so they sit on opposite
sides of `pnpm build`. `listing:assets` exits non-zero the moment a storyboard shot's subject goes
missing, so run each command on its own line rather than chaining with `&&`, or a refusal will take
`verify:listing` down with it.

    pnpm icons
    pnpm build
    pnpm listing:assets
    pnpm verify:listing

Copy lives in `packages/devtools/listing/copy.md`; the generated upload set lands in
`packages/devtools/listing/out/`. `pnpm listing:assets` fails while any storyboard shot's subject is
unreachable, rather than quietly shipping a short gallery, and a refused shot deletes its own stale
PNG so the directory can never claim a delivery the run denied. **All five shots render today**, so
the command exits 0 — which is the gallery having caught up with the product, not the gates being
relaxed. The gallery is Timeline, a protocol violation, a LangGraph Platform capture with its
derived AG-UI events, the UI inspector, and the export panel offering a Threadplane test; each shot
imports one of three captures `pnpm listing:fixture` writes (`demo`, `demo-langgraph`,
`demo-genui`), and none needs a Threadplane development build. See
[the listing design](docs/superpowers/specs/2026-08-15-chrome-web-store-listing-design.md).

### Tests

```bash
pnpm test                                  # run once, whole workspace
pnpm --filter ag-ui-devtools exec vitest   # watch mode
```

`pnpm test` runs the two packages **one after the other** (`--workspace-concurrency=1`), not at
once. The harness package drives a real browser and asserts on wall-clock arrival times, and
running it alongside the devtools unit suite made it measure a machine with no spare cores: the
capture path was observed lagging by tens of seconds, and the capture e2e failed intermittently
because of it. The serial run costs about ten seconds and buys a gate whose failures mean
something.

Tests live next to their sources as `*.test.ts` and run under Node — `src/core/` contains no Chrome
APIs, which is enforced by an ESLint rule and by a check that no `chrome.` reference survives into
`core/`'s build output. That boundary is also what lets `core/` be lifted into a CLI or a VS Code
panel later.

### Verifying the build output

`pnpm verify:build` runs against a real `dist/` and asserts what typecheck, lint, and unit tests
structurally cannot see:

- each manifest entry point's **emitted chunk contains the code it should** — the MAIN-world script
  carries the `__AGUI_DEVTOOLS__` marker and no `chrome.runtime` reference, the ISOLATED relay
  carries its message listener, the service worker carries its `onConnect` handler;
- the manifest privacy invariants above;
- `panel.html` and `devtools.html` reached `dist/`;
- no `*.map` files ship;
- the version is the same everywhere it is stated — the built manifest, both `package.json`s, and
  the page marker's `MARKER_VERSION`;
- `public/icons/*.png` are fresh against `listing/icon.svg` — checked by comparing a committed
  SHA-256 of the source SVG, not by re-rendering, so this needs no browser and is identical on
  every platform.

This exists because a real regression got through everything else: two entry points shared the
basename `index.ts`, CRXJS keys emitted scripts by basename, and the MAIN-world content script was
silently pointed at the **service worker's** chunk. The build exited 0 and every other gate passed
on an extension that threw on every page load. Keep entry-point basenames distinct.

### Keeping up with the protocol

AG-UI is pre-1.0 and still moving. `@ag-ui/core` is a **devDependency only** — no Zod in the shipped
bundle, no version coupling. The event-shape table is generated from its Zod schemas and committed:

```bash
pnpm gen:events
git diff --stat packages/devtools/src/core/events/event-table.generated.ts
```

A clean diff means the protocol has not moved. A non-empty diff is the chore: review it, run
`pnpm test`, and commit the regenerated table. Unknown event types always render as warnings, never
errors, so a protocol addition degrades gracefully between regenerations.

## Releases

CI runs typecheck, lint, test, build, `verify:build`, `verify:listing`, and `screenshot:panel` on
every push and pull request. `screenshot:panel` is the gate that catches an unstyled or blank
panel — the whole of the rest of that list once passed on a `dist/` whose panel had no stylesheet
at all. Pushing a `v*` tag runs the same checks and attaches `ag-ui-devtools-<version>.zip` to a
GitHub release.
Chrome Web Store upload is manual; [`docs/store/`](docs/store/) holds the checklist for each submission.

## Contributing

Pull requests welcome — start with [CONTRIBUTING.md](./CONTRIBUTING.md), which covers the setup, the
gates CI runs, and the four conventions that explain most review comments here. Participation is
governed by the [Code of Conduct](./CODE_OF_CONDUCT.md).

Found a security problem? Please follow [SECURITY.md](./SECURITY.md) rather than opening a public
issue.

## License

MIT. See [LICENSE](./LICENSE).

## Credits

Built and maintained by the [Threadplane](https://threadplane.ai) team. The tool is deliberately
framework-neutral: it works against any AG-UI stream — CopilotKit, the AG-UI Dojo, a hand-rolled
server — and requires nothing from Threadplane.
