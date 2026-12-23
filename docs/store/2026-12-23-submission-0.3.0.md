# Chrome Web Store submission — AG-UI DevTools 0.3.0

**Date:** 2026-12-23 · **After:** 0.2.0 (tag `v0.2.0`) · **Branch:** `release/0.3.0`

A checklist for the Chrome Web Store developer dashboard. The text is copied from
`packages/devtools/listing/copy.md` and the images from `packages/devtools/listing/out/`. If one of
those changes, update it there and copy it here again.

**Publish this before the next Threadplane npm release.** That release's AG-UI sessions send version 2
reports, which 0.2.0 does not read. Until people have 0.3.0, React AG-UI apps that use
`useAgentDevtools` would lose their Signals tab.

---

## 0. Before you open the dashboard

- [ ] Merge `release/0.3.0` to `main`.
- [ ] Tag the merge. Pushing `v0.3.0` runs CI's `release` job, which builds, verifies and packages the
      extension and attaches `ag-ui-devtools-0.3.0.zip` to a public GitHub release.
      ```bash
      git checkout main && git pull
      git tag -a v0.3.0 -m "AG-UI DevTools 0.3.0"
      git push origin v0.3.0
      ```
- [ ] Once the job is green, download the zip from
      <https://github.com/blove/ag-ui-chrome-extension/releases/tag/v0.3.0> and paste §7 over the
      generated notes. A local build of `aa15555` was 194,925 bytes and 30 zip entries, so expect about
      that; the hash differs between machines.
- [ ] Check the zip: `unzip -p ag-ui-devtools-0.3.0.zip manifest.json` shows `"version": "0.3.0"`,
      `"permissions": ["storage", "scripting"]` and no `host_permissions`.

**What changed in the manifest since 0.2.0:** only `version`. No new permission means Chrome does not
disable the extension on update, and shows no consent prompt.

---

## 1. Package tab

- [ ] Upload `ag-ui-devtools-0.3.0.zip`. For an item that is already on the store: **Package** →
      **Upload new package**. If neither 0.1.0 nor 0.2.0 was ever submitted: **New item**, and fill in
      every field below, §2.4 to §2.6 included.
- [ ] Confirm the dashboard reads version **0.3.0** and shows no manifest errors.

---

## 2. Store listing tab

### 2.1 Summary

Unchanged. The store takes it from the manifest's `description` (126 characters, limit 132).

```
Inspect, validate, and replay AG-UI and LangGraph Platform agent streams. No SDK, no code change, no data leaves your browser.
```

### 2.2 Description — replace the whole field

Plain text; the store does not render Markdown. 3,847 characters (limit 16,000). Two changes since
0.2.0: the Threadplane test runs in Angular and React apps, and the Developer mode paragraph no longer
names a version.

```
Debug agent streams on the wire, not in your app

AG-UI is an event protocol over server-sent events, and LangGraph Platform streams its runs the same way. When an agent run misbehaves, the Network panel shows you an opaque text/event-stream and console.log shows you what your app thinks happened. AG-UI DevTools shows you the wire: every event in order, grouped into runs, with the protocol violations named and located.

Why the existing options do not work

• Chrome's Network panel gives you raw data: lines. No decoding, no run grouping, no state reconstruction, no validation.
• In-app inspectors ship inside your bundle, are tied to one framework, and cannot help an Angular, Vue, or vanilla AG-UI app at all.
• Editor extensions need a runtime in dev mode, so they go dark exactly where bugs are hardest to reproduce.

This is a wire-level tool. It attaches to the protocol instead of the framework.

What it does

• Captures agent streams from fetch, XMLHttpRequest, and EventSource
• Decodes SSE framing and groups events into runs and threads
• Reads LangGraph Platform runs too — every frame keeps its LangGraph event name, subgraphs fold into child runs, and the panel shows the AG-UI events each frame implies, so one timeline covers both
• Validates protocol invariants and names each violation at the event that caused it
• Reconstructs messages, tool-call trees, and state with full RFC 6902 patch history
• Measures time to first token, run duration, and streaming stalls — in the run table and on the timeline
• Inspects generative UI — A2UI and json-render surfaces as component trees, flagging types the app's catalog lacks
• Records and replays — export a capture as .agui.jsonl and reopen it anywhere
• Turns a run into a test — any capture exports as a TypeScript fixture module, and a LangGraph run as a ready-to-run Threadplane spec for an Angular or a React app, which replays it through @threadplane/langgraph's MockAgentTransport
• Names the CopilotKit runtime and the agents it reports, read from the /info response the page already fetches
• Flags an enabled tab in the toolbar once it speaks AG-UI or LangGraph Platform

Privacy, stated as fact

This tool sits where prompts and completions flow, so its posture is not a matter of trust:

• No network egress. Ever. No remote host permissions, no fetch from the service worker or the panel, no telemetry, no update pings, no crash reporting.
• Opt in per origin. The extension ships inert. Only localhost, 127.0.0.1, and 0.0.0.0 are registered up front; every other origin takes an explicit click.
• Nothing on disk by default. Capture lives in memory with a chrome.storage.session mirror that Chrome clears when the browser closes.
• Headers are never captured except content-type. Authorization headers and cookies are never read, never stored, never exported.
• Redaction on export for bug-report bundles: text, reasoning, tool arguments, tool results and state values are replaced in the events that carry them — field by field on a LangGraph capture; see the privacy policy for the exceptions — while structure, types, ordering, sizes and timings survive, which is what a protocol bug report actually needs.
• One switch changes what a page does, and it is off. Developer mode is per origin, off by default, and offered only where capture is enabled. With it on, the panel can hand an app built to accept one — a Threadplane development build — a script for its next agent run: events the app plays through its own code. It is data, never code the extension runs, and on any other app it does nothing.

Every claim above is checkable by reading the built manifest.json, and the repository's build verification asserts them on every commit.

Open source

MIT licensed. Source, issues, and the full specification: https://github.com/blove/ag-ui-chrome-extension
```

### 2.3 Screenshots — delete all five, then upload in this order

All 1280×800 PNG, from `packages/devtools/listing/out/`. Same five subjects as 0.2.0, all reshot in the
new design. Each shows an imported demo capture, which a reviewer can reproduce (§4).

| Order | File | Headline |
|---|---|---|
| 1 | `1-timeline.png` | Every AG-UI event, decoded and in order |
| 2 | `2-issues.png` | Protocol violations, named and located |
| 3 | `3-langgraph.png` | LangGraph Platform streams, read as AG-UI |
| 4 | `4-ui.png` | Generative UI, component by component |
| 5 | `5-export.png` | Record a run. Replay it — or ship it as a test. |

### 2.4 Promotional images — replace both

- [ ] **Small promo tile (440×280):** `listing/out/promo-small-440x280.png`
- [ ] **Marquee (1400×560):** `listing/out/marquee-1400x560.png`

### 2.5 Store icon

Unchanged: `packages/devtools/public/icons/icon-128.png`.

### 2.6 Unchanged fields, for checking

| Field | Value |
|---|---|
| Title | AG-UI DevTools |
| Category | Developer Tools |
| Language | English |
| Official URL / website | https://threadplane.ai |
| Support URL | https://github.com/blove/ag-ui-chrome-extension/issues |

---

## 3. Privacy practices tab

Every answer is the same as for 0.2.0, repeated here for checking.

### 3.1 Single purpose description

```
Capture and inspect AI agent event streams (the AG-UI protocol and LangGraph Platform) on pages the user explicitly enables, for debugging.
```

### 3.2 Permission justifications

**storage**
```
chrome.storage.local holds one thing - the per-origin Developer mode switch, off by default, removed when the user turns it off or revokes the origin. chrome.storage.session mirrors each inspected tab's captured events and detection state so they survive the service worker being suspended; Chrome clears it when the browser closes. Nothing is synced and nothing is written to disk unless the user exports a capture themselves. The per-origin capture opt-in is Chrome's own optional host permission grant, not a stored value.
```

**scripting**
```
Registers the capture content scripts at runtime on origins the user has explicitly granted, via chrome.scripting.registerContentScripts. This is required precisely because the extension ships with no static remote host permissions - without it, capture could only ever work on localhost.
```

**Host permission justification** (for `optional_host_permissions`: `http://*/*`, `https://*/*`)
```
Requested one origin at a time, only when the user clicks to enable capture on that page. It is needed to read the server-sent-event response bodies the page is already receiving. No origin is granted at install time.
```

### 3.3 Are you using remote code?

**No, I am not using remote code.** If the dashboard asks for a justification anyway:

```
No. Every script the extension runs ships in the package; it loads nothing from a CDN or any server, and has no fetch, XHR or WebSocket of its own. The panel calls chrome.devtools.inspectedWindow.eval with two constant expressions bundled in the package (reading location.origin, and the page's ng-version attribute). Developer mode, off by default per origin, sends the inspected page a script of agent-protocol events as JSON data in a DOM CustomEvent, for a Threadplane development build to play through its own code; the extension never evaluates it.
```

Checked on the 0.3.0 build: no `new Function`, no `importScripts`, and the only URLs in the shipped
files are XML namespaces and three A2UI catalog **identifiers**, which are compared as strings and never
fetched. The new fonts ship in the package.

### 3.4 Data usage

0.3.0 handles no new kind of user data. Version 2 reports carry the same thing as version 1: the
**names** of what changed, never values.

- [ ] Keep the data-type answers from the last submission. For a first submission, the extension
      transmits nothing off the device; if you want the conservative reading of "collect", tick
      **Website content** and nothing else.
- [ ] Tick all three certifications.
- [ ] Privacy policy URL: `https://github.com/blove/ag-ui-chrome-extension/blob/main/PRIVACY.md`

---

## 4. Test instructions (reviewer notes)

The links work once the `v0.3.0` tag exists.

```
AG-UI DevTools is a Chrome DevTools panel for debugging AI-agent event streams (the AG-UI protocol and LangGraph Platform). It needs no account, no login and no backend.

QUICKEST CHECK - works on any page, needs no agent app:
1. Download a demo capture: https://github.com/blove/ag-ui-chrome-extension/raw/v0.3.0/packages/devtools/listing/fixtures/demo.agui.jsonl (also demo-langgraph.agui.jsonl and demo-genui.agui.jsonl in the same folder).
2. Open any web page, open DevTools (F12), and choose the "AG-UI" panel (behind the >> overflow if the tab strip is full).
3. Click Import and choose the file. The Timeline fills with two runs; the toolbar shows "1 issue" - click the red row near the end to see the protocol violation. Runs, State, Messages, UI and Session show the same capture from other angles. The demo-genui file shows the UI tab's component tree; demo-langgraph shows a LangGraph Platform stream and, under Session > Export, an enabled "Download Threadplane test" button.
Importing reads a local file only; nothing is uploaded.

LIVE CAPTURE:
- On http://localhost, 127.0.0.1 or 0.0.0.0, capture is on by default (the content scripts are registered for those origins in the manifest). Any app that streams AG-UI or LangGraph Platform events over server-sent events appears in the panel live.
- On any other origin the panel shows "Enable capture for <origin>". Clicking it requests that one origin through chrome.permissions (optional_host_permissions) and registers the content scripts for it with chrome.scripting.registerContentScripts; the panel then offers to reload the page, which capture needs. Nothing is captured on an origin the user has not enabled.
- The toolbar icon shows a badge (AG, LG or A+L) on a tab whose page has spoken AG-UI or LangGraph Platform, on enabled origins only. The icon has no popup.

DEVELOPER MODE (off by default):
- The Simulate tab (and Session > Run simulator) has a "Developer mode for <origin>" switch, offered only on an origin where capture is enabled, stored per origin in chrome.storage.local, and shown by a banner on every panel tab while on.
- With it on, the Simulate tab can "Arm" a script for the page's NEXT agent run - e.g. an interrupt awaiting approval, a subagent handoff, or a malformed event - so an app's approval UI can be exercised without calling a model. The script is JSON data, delivered to the page's top frame as a DOM CustomEvent; the extension never executes it. It only has an effect on an app built to listen for it: a Threadplane development build that includes its DevTools hook, such as an Angular app on Threadplane 0.3.4 to 0.3.7. On any other page the arm is reported as unanswered and nothing changes.
- The switch is checked by the extension's isolated content script against the page's own origin before anything is dispatched.

PRIVACY: the extension makes no network requests of its own, has no static host permissions, captures no headers except content-type, and keeps captures in memory and chrome.storage.session only. Export (to a file the user chooses) is the only way data leaves the panel. Policy: https://github.com/blove/ag-ui-chrome-extension/blob/main/PRIVACY.md. Source (MIT): https://github.com/blove/ag-ui-chrome-extension
```

---

## 5. Distribution and submit

- [ ] Distribution: public, all regions, or whatever the last submission used.
- [ ] **Submit for review.** Untick "publish after approval" if you want to choose the moment.

---

## 6. After approval

- [ ] Publish, install from the store in a clean profile, and confirm the card reads
      **AG-UI DevTools 0.3.0** with no errors on `chrome://extensions`.
- [ ] If an earlier version was on the store: in a profile that had it with a non-localhost origin
      enabled, update and confirm capture still works there without granting again.
- [ ] Import `demo.agui.jsonl` and check the panel against the screenshots.
- [ ] Update the README's "Status" section, which says the extension is not on the store yet.
- [ ] Then publish the next Threadplane release. After it, consider adding Signals and Simulate to "What
      it does". They are left out for now because Angular apps on Threadplane 0.4.0 send no reports.

---

## 7. GitHub release notes — v0.3.0

```markdown
## AG-UI DevTools 0.3.0

A new look, a **Threadplane test export** that works with current Threadplane, and support for **A2UI
1.0**. No new permissions.

### New
- **New design** — neutral light and dark themes with one accent colour, and each event marked with its
  kind in the same colour as its bar in the waterfall. Text meets 4.5:1 contrast in both themes, and every
  control shows keyboard focus. (#63)
- **A2UI 1.0** — the UI tab reads 1.0 surfaces by 1.0's rules. Working ones were marked broken before, and
  messages Threadplane refuses are now shown as refused. (#64)
- **Ready for the next Threadplane release** — Signals reads the new reports its AG-UI sessions send. If
  you use Signals with an AG-UI app, update the extension before you update Threadplane. (#64)

### Fixes
- **Download Threadplane test** wrote a file that could not run on Threadplane 0.4 or later. It now runs
  in Angular and React apps, and asserts only what the capture shows. It needs Threadplane 0.4 or later.
  (#65)
- A `__proto__` key in a capture is kept in both TypeScript exports. (#65)
- Simulate no longer shows the user's message twice with the LangGraph templates. (#64)
- With many runs, the keyboard could move to a run outside the visible part of the run picker. (#63)
- The Runs table no longer cuts off its Issues column at 760px. (#63)

### Permissions
Unchanged. The download grows from about 100 KB to 195 KB, because the fonts are in the package.

**Full changelog:** https://github.com/blove/ag-ui-chrome-extension/compare/v0.2.0...v0.3.0
```
