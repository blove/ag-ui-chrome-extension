/**
 * Screenshot the built panel, and fail if it is unstyled or if real data does not render.
 *
 * WHY THIS EXISTS. The previous milestone shipped a `dist/` whose panel had NO STYLESHEET at
 * all. `pnpm typecheck`, `pnpm lint`, `pnpm test`, `pnpm build` and `pnpm verify:build` all
 * passed on it, because none of them renders anything: the panel document is isolated and
 * inherits nothing, so with no CSS it rendered as UA defaults — black text on a transparent
 * background, invisible under the DevTools dark theme. A human loading the extension and
 * looking at it was the only gate that caught it. This script is that gate, automated.
 *
 * It serves `dist/` over a local static server (ES modules will not load over `file://`),
 * installs a small `chrome` shim so the panel bundle runs outside DevTools, and then runs two
 * phases. The server and shim themselves live in `panel-harness.ts` — start debugging a serving
 * problem there, not here.
 *
 *   1. PAINT — load the panel once per colour scheme, assert the document is actually painted
 *      and that the two schemes differ, and write a PNG each. Then the same for every registered
 *      tab with real content in it (`tab-<id>-<scheme>.png`), and that no focus ring is cut off.
 *   2. DATA  — drive the real UI: import the `happy-run` and `malformed` fixtures through the
 *      panel's own file input, assert the malformed capture annotates exactly the rows the
 *      validator flags and that the issue badge filters to them, and assert a partially decoded
 *      capture keeps saying so after the user leaves the tab it was imported on.
 *   3. EXPORT — click the real export controls and assert a real file arrives with real content.
 *      Design decision E1 chose `Blob` + `URL.createObjectURL` + a programmatic anchor precisely
 *      so that no `downloads` permission is needed, and flagged the mechanism as UNVERIFIED in a
 *      panel document. Nothing else in this repository can see whether it works: every unit test
 *      stubs the writer, because a jsdom `Blob` is not a browser download. This phase runs twice —
 *      over `dist/` served on http, and again with the REAL UNPACKED EXTENSION loaded, driving
 *      `chrome-extension://<id>/src/panel/panel.html`, which is the origin and the CSP a DevTools
 *      panel document actually has.
 *
 * Each phase is skipped when an earlier one fails: there is no point asserting on rows in a panel
 * that is not painting at all, and the earlier output is the diagnosis.
 *
 * Run: `pnpm build && pnpm screenshot:panel` (first run also needs
 * `pnpm exec playwright install chromium-headless-shell` — the shell is what a default headless
 * `chromium.launch()` resolves to, and it is what CI installs). `PANEL_DIST` points it at a
 * different build, which is how the gate itself is tested against a deliberately unstyled variant.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Browser, BrowserContext, Page } from 'playwright';
import { chromium } from 'playwright';
import type { TabId } from '../src/panel/model/panel-types';
import { TABS } from '../src/panel/tabs/registry';
import {
  HARNESS_INSPECTED_ORIGIN,
  importFixture,
  loadPanelFonts,
  openPanel,
  PANEL_PATH,
  SIGNALS_INSPECTED_ORIGIN,
  SIGNALS_SEED,
  GENUI_RENDER_REPORT,
  type ShimKind,
  startServer,
} from './panel-harness';

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const distDir = process.env.PANEL_DIST ?? join(packageRoot, 'dist');
const outDir = process.env.PANEL_SHOTS ?? join(packageRoot, '.screenshots');
const fixtureDir = join(packageRoot, 'src/test/fixtures');

const failures: string[] = [];

function fail(message: string): void {
  failures.push(message);
}

function seqsOf(page: Page, selector: string): Promise<number[]> {
  return page.$$eval(selector, (els) =>
    els.map((el) => Number(el.getAttribute('data-seq') ?? '-1')),
  );
}

/**
 * The panel's text is drawn with the bundled fonts, not only styled with their names.
 *
 * Asked of the renderer, because nothing on the page can tell: `getComputedStyle` reports the stack
 * whichever font won, and `document.fonts.check()` is true for a family that does not exist. A font
 * that fails to load leaves a panel that looks fine in the system's font.
 *
 * Reads the empty state, whose heading is in one family and whose `<code>` is in the other.
 */
async function checkFontsRender(page: Page, where: string): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send('DOM.enable');
    await cdp.send('CSS.enable');
    const { root } = await cdp.send('DOM.getDocument');
    for (const [selector, family] of [
      ['.agui-empty__title', 'Archivo'],
      ['.agui-empty__detail code', 'JetBrains Mono'],
    ] as const) {
      const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector });
      if (nodeId === 0) {
        fail(`no ${selector} at ${where}, so the ${family} text could not be checked.`);
        continue;
      }
      const { fonts } = await cdp.send('CSS.getPlatformFontsForNode', { nodeId });
      if (fonts.length === 0 || !fonts.every((f) => f.isCustomFont && f.familyName.startsWith(family))) {
        const drawn = fonts.map((f) => `${f.familyName}${f.isCustomFont ? '' : ' (system)'}`);
        fail(`${selector} is drawn in ${drawn.join(', ') || 'no font'} at ${where}, not the bundled ${family}.`);
      }
    }
  } finally {
    await cdp.detach();
  }
}

/* -------------------------------------------------------------------------- */
/* Phase 1 — is the panel painted at all, and does it follow the theme?        */
/* -------------------------------------------------------------------------- */

async function checkPaint(browser: Browser, origin: string, htmlMentionsCss: boolean) {
  const painted: Record<string, string> = {};

  for (const scheme of ['light', 'dark'] as const) {
    const session = await openPanel(browser, origin, { scheme });
    const probe = await session.page.evaluate(() => {
      const body = getComputedStyle(document.body);
      return {
        background: body.backgroundColor,
        color: body.color,
        text: (document.body.innerText || '').trim().length,
        height: document.body.getBoundingClientRect().height,
      };
    });

    await session.page.screenshot({ path: join(outDir, `panel-${scheme}.png`), fullPage: true });
    await checkFontsRender(session.page, `the ${scheme} scheme`);

    if (session.errors.length > 0) {
      fail(`panel logged errors in ${scheme} scheme: ${session.errors.join(' | ')}`);
    }
    // Transparent body means no stylesheet reached the document.
    if (probe.background === 'rgba(0, 0, 0, 0)' || probe.background === 'transparent') {
      fail(
        `body has no background colour in ${scheme} scheme — the panel is unstyled, which is ` +
          'invisible under the DevTools dark theme. ' +
          (htmlMentionsCss
            ? `dist/${PANEL_PATH} does reference a stylesheet, so it failed to load.`
            : `dist/${PANEL_PATH} references no stylesheet at all.`),
      );
    }
    if (probe.text < 20) {
      fail(`panel rendered ${String(probe.text)} characters in ${scheme} scheme.`);
    }
    if (probe.height < 100) {
      fail(`panel body is ${String(probe.height)}px tall in ${scheme} scheme.`);
    }
    // Requirements §11: the panel makes no request of its own. Everything it fetches must be
    // the local server serving dist/ — no CDN font, no telemetry, no analytics beacon.
    const offSite = session.requests.filter((url) => !url.startsWith(origin));
    if (offSite.length > 0) {
      fail(`panel issued off-origin requests in ${scheme} scheme: ${offSite.join(', ')}`);
    }
    painted[scheme] = `${probe.background} / ${probe.color}`;
    await session.close();
  }

  // A theme-blind panel passes every check above while ignoring the DevTools theme entirely.
  if (painted.light === painted.dark) {
    fail(
      `light and dark render identically (${String(painted.light)}). The panel is not ` +
        'responding to prefers-color-scheme, which is how Chrome propagates the DevTools theme.',
    );
  }

  return painted;
}

/** How to fill one tab with real content: a capture to import, or a stand-in live page, then what to click. */
interface TabContent {
  from: { capture: string } | { shim: ShimKind };
  show: (page: Page) => Promise<void>;
}

/** Keyed by `TabId`, so a new tab does not compile until it says what it shows here. */
const TAB_CONTENT: Record<TabId, TabContent> = {
  timeline: {
    from: { capture: join(packageRoot, 'listing/fixtures/demo.agui.jsonl') },
    show: async (page) => {
      await page.click('.agui-event-row[data-seq="10"]');
      await page.waitForSelector('.agui-detail__payload');
    },
  },
  runs: {
    from: { capture: join(fixtureDir, 'runs-edge.agui.jsonl') },
    show: async (page) => {
      // Choosing a run leads to Timeline, so come back for the row it leaves marked.
      await page.click('[data-testid="run-row-r_gamma"]');
      await page.click('#agui-tab-runs');
      await page.waitForSelector('.agui-runs__row[aria-current="true"]');
    },
  },
  state: {
    from: { capture: join(fixtureDir, 'state-edge.agui.jsonl') },
    show: async (page) => {
      await page.locator('.agui-scrub__tick[data-failed="true"]').first().click();
      await page.waitForSelector('.agui-op[data-failed="true"]');
    },
  },
  messages: {
    from: { capture: join(fixtureDir, 'messages-edge.agui.jsonl') },
    show: async (page) => {
      await page.waitForSelector('.agui-tool[data-args="failed"]');
    },
  },
  ui: {
    from: { shim: 'devtools-live-genui' },
    show: async (page) => {
      await page.locator('.agui-ui__node[data-component]').nth(2).click();
      await page.waitForSelector('.agui-ui__props');
    },
  },
  signals: {
    from: { shim: 'devtools-live-signals' },
    show: async (page) => {
      await page.locator('.agui-signals__col').first().click();
      await page.click('#agui-tab-signals');
      await page.waitForSelector('.agui-signals__cell[data-selected="true"]');
    },
  },
  simulate: {
    from: { shim: 'devtools-live-simulate' },
    show: async (page) => {
      await page.click('.agui-simulate input[role="switch"]');
      await page.click('.agui-simulate__arm-button');
      // The state it ends in. The one before lasts 300ms, which a loaded machine can miss.
      await page.waitForSelector('.agui-simulate__arm[data-state="consumed"]');
    },
  },
  session: {
    from: { capture: join(fixtureDir, 'copilotkit-info.agui.jsonl') },
    show: async (page) => {
      await page.waitForSelector('.agui-session');
    },
  },
};

/** Every element of the open tab that draws text itself, in document order, with its text colour. */
function tabText(page: Page): Promise<{ where: string; color: string }[]> {
  return page.$$eval('.agui-app__tabpanel *', (els) =>
    els
      .filter((el) => el.getClientRects().length > 0)
      .filter((el) => [...el.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && (n.textContent ?? '').trim() !== ''))
      .map((el) => ({
        where: `${el.className || el.tagName.toLowerCase()} ${JSON.stringify((el.textContent ?? '').slice(0, 30))}`,
        color: getComputedStyle(el).color,
      })),
  );
}

/**
 * Focus every control on screen in turn, and name each whose ring is missing or partly cut off.
 *
 * A ring is drawn outside its element, so any box that scrolls or clips cuts it where the element
 * reaches that box's edge, and the stylesheet gives no sign of it. The panel is mostly such boxes.
 */
async function brokenFocusRings(page: Page): Promise<string[]> {
  // The browser draws the ring for focus moved by a script only when the last input was a key.
  await page.keyboard.press('Tab');
  return page.evaluate(() => {
    const broken = new Set<string>();
    for (const el of document.querySelectorAll<HTMLElement>('button, input, select, textarea, a[href], [tabindex]')) {
      el.focus();
      if (document.activeElement !== el) continue; // Disabled, or not displayed.
      const style = getComputedStyle(el);
      const name = `.${el.className || el.tagName.toLowerCase()}`;
      if (!el.matches(':focus-visible') || style.outlineStyle === 'none') {
        broken.add(`${name} draws no ring`);
        continue;
      }
      const reach = parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset);
      const box = el.getBoundingClientRect();
      for (let around = el.parentElement; around !== null; around = around.parentElement) {
        const { overflowX, overflowY } = getComputedStyle(around);
        if (overflowX === 'visible' && overflowY === 'visible') continue;
        const outer = around.getBoundingClientRect();
        const left = outer.left + around.clientLeft;
        const top = outer.top + around.clientTop;
        const cut = [
          top - (box.top - reach),
          box.right + reach - (left + around.clientWidth),
          box.bottom + reach - (top + around.clientHeight),
          left - (box.left - reach),
        ].map((px) => Math.max(0, Math.round(px * 10) / 10));
        if (cut.some((px) => px > 0.5)) {
          broken.add(`${name} loses ${cut.join('/')}px (top/right/bottom/left) of its ring to .${around.className}`);
        }
      }
    }
    return [...broken];
  });
}

/**
 * Every registered tab, with content, in both schemes.
 *
 * One panel per tab, switched from light to dark in place: that is what a panel does when the DevTools
 * theme changes, and it is half the page loads. `checkPaint` above covers a panel that starts dark. The
 * tabs run at the same time, each in its own context, to keep the gate short.
 */
async function checkTabs(browser: Browser, origin: string): Promise<void> {
  await Promise.all(TABS.map(({ id }) => checkTab(browser, origin, id)));
}

async function checkTab(browser: Browser, origin: string, id: TabId): Promise<void> {
  const { from, show } = TAB_CONTENT[id];
  const session = await openPanel(browser, origin, { shim: 'shim' in from ? from.shim : 'no-devtools' });
  const { page } = session;
  try {
    if ('capture' in from) await importFixture(page, from.capture);
    await page.waitForSelector('.agui-event-row');
    await page.click(`#agui-tab-${id}`);
    await show(page);
    const open = await page.getAttribute('[role="tab"][aria-selected="true"]', 'id');
    if (open !== `agui-tab-${id}`) fail(`the ${id} tab was filled, but the panel is showing ${String(open)}.`);
    // Off every control, so nothing is drawn hovered.
    await page.mouse.move(700, 2);

    const texts: { where: string; color: string }[][] = [];
    for (const scheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      await page.screenshot({ path: join(outDir, `tab-${id}-${scheme}.png`) });
      texts.push(await tabText(page));
    }
    const [light = [], dark = []] = texts;
    if (light.length < 5) {
      fail(`the ${id} tab draws ${String(light.length)} pieces of text with real content in it. It is blank or nearly so.`);
    }
    // Text that keeps its colour while the ground turns over is unreadable in one of the two.
    const fixed = light.filter((text, i) => text.color === dark[i]?.color).map(({ where }) => where);
    if (fixed.length > 0) {
      fail(`the ${id} tab draws text in the same colour in both schemes: ${fixed.slice(0, 5).join('; ')}`);
    }

    const rings = await brokenFocusRings(page);
    if (rings.length > 0) fail(`focus is not fully visible on the ${id} tab: ${rings.join('; ')}`);

    const offSite = session.requests.filter((url) => !url.startsWith(origin));
    if (offSite.length > 0) fail(`the ${id} tab issued off-origin requests: ${offSite.join(', ')}`);
    if (session.errors.length > 0) fail(`the ${id} tab logged errors: ${session.errors.join(' | ')}`);
  } catch (error) {
    // Usually a wait for content that never came. The tabs share one run, so say which it was.
    fail(`the ${id} tab could not be shown with its content: ${String(error)}`);
  } finally {
    await session.close();
  }
}

/**
 * Controls the panel styles but cannot reach from here.
 *
 * `.agui-app__note-action` is the Reload button offered after a successful origin grant. That
 * state needs a real `chrome.permissions` grant, which this harness has no way to produce — so
 * without this check the one control the live-capture task added to the note band would ship
 * unverified, which is exactly the class of regression this gate exists for (a control present
 * in the markup and completely unstyled). The element is mounted directly and asked whether the
 * stylesheet reached it.
 */
async function checkUnreachableControls(browser: Browser, origin: string): Promise<void> {
  const session = await openPanel(browser, origin, { scheme: 'light' });
  try {
    /*
     * The banner's own action is the reference: it is already covered by this gate, and the note
     * action is deliberately the same control minus a top margin. Written as a `map` over an
     * inline arrow rather than a named helper — esbuild's `keepNames` rewrites a named function
     * to reference `__name`, which does not exist in the page.
     */
    const [note, banner] = await session.page.evaluate(() =>
      ['agui-app__note-action', 'agui-banner__action'].map((className) => {
        const button = document.createElement('button');
        button.className = className;
        button.textContent = 'Reload the inspected page';
        document.body.append(button);
        const style = getComputedStyle(button);
        const read: Record<string, string> = {
          color: style.color,
          borderColor: style.borderTopColor,
          cursor: style.cursor,
        };
        button.remove();
        return read;
      }),
    );

    if (note === undefined || banner === undefined) {
      fail('could not measure .agui-app__note-action against .agui-banner__action.');
      return;
    }
    for (const [property, value] of Object.entries(note)) {
      const reference = banner[property];
      if (value !== reference) {
        fail(
          `.agui-app__note-action ${property} is ${value}, but .agui-banner__action — the same ` +
            `control, one band up — is ${String(reference)}. The Reload button offered after an ` +
            'origin grant is not picking up its rule.',
        );
      }
    }
  } finally {
    await session.close();
  }
}

/**
 * THE REMEDY THAT CANNOT WORK — photographed, and its wording asserted.
 *
 * Chrome discards dynamically registered content scripts when an extension updates and keeps the
 * host permission. The origin is then granted with nothing registered for it, and until the worker
 * started reconciling at startup that killed capture permanently for every origin a user had ever
 * granted. The panel had ONE banner for the resulting state — "the capture layer is not loaded in
 * this page" — and it offered a page reload. In this failure mode a reload does exactly nothing:
 * there are no scripts registered to load. The user reloads, reads the identical message, and
 * concludes the tool is broken.
 *
 * WHY IT IS A VISUAL GATE AND NOT ONLY A UNIT TEST. The failing thing here is WORDING, on a state
 * no other gate can reach: it needs a granted origin plus a worker saying nothing is registered
 * for it, and neither is producible from a script without the shim. The unit tests hold the branch;
 * this holds what a person actually reads, at the size they read it.
 */
async function checkNotRegisteredBanner(browser: Browser, origin: string): Promise<void> {
  const session = await openPanel(browser, origin, {
    scheme: 'light',
    shim: 'devtools-granted-unregistered',
  });
  try {
    const banner = session.page.locator('.agui-banner');
    try {
      await banner.waitFor({ timeout: 5000 });
    } catch {
      fail(
        'the capture banner never rendered for a granted-but-unregistered origin. That state is ' +
          'the one an extension update leaves behind, and the panel has to say something about it.',
      );
      return;
    }
    // Past the load-report grace period, so a regression that brought the post-grant Reload note
    // band back would be on screen by the time this reads the document.
    await session.page.waitForTimeout(2200);
    await session.page.screenshot({
      path: join(outDir, 'capture-not-registered.png'),
      fullPage: true,
    });

    const text = ((await banner.textContent()) ?? '').replace(/\s+/g, ' ').trim();
    if (text === '') {
      fail('the capture banner rendered empty for a granted-but-unregistered origin.');
      return;
    }
    if (!/capture scripts are not registered/i.test(text)) {
      fail(
        'the granted-but-unregistered banner does not say the capture scripts are not ' +
          `registered. It says: ${text}`,
      );
    }
    if (!text.includes(HARNESS_INSPECTED_ORIGIN)) {
      fail(`the granted-but-unregistered banner does not name the origin. It says: ${text}`);
    }
    // THE ASSERTION THIS PHASE EXISTS FOR.
    if (/reload/i.test(text)) {
      fail(
        'the granted-but-unregistered banner tells the user to reload. Nothing is registered for ' +
          `this origin, so a reload provably cannot help — that is the remedy that sent the user ` +
          `round in a circle. It says: ${text}`,
      );
    }

    const action = session.page.locator('.agui-banner__action');
    // `count()` rather than a bare `textContent()`: a banner with no action at all is a real and
    // likely regression, and it should be reported as one rather than as a 30 s locator timeout
    // that buries every assertion above it.
    const label =
      (await action.count()) === 0 ? '' : ((await action.textContent()) ?? '').trim();
    if (!/^Register the capture scripts for /.test(label)) {
      fail(
        `the granted-but-unregistered banner offers "${label}" rather than re-registration. ` +
          'The banner may not leave the user with nothing to do about a state it just described.',
      );
    }

    // And not anywhere else on screen either: the note band under the banner offers its own
    // Reload, and a panel showing both would be contradicting itself in two paragraphs.
    const reloads = await session.page.locator('button', { hasText: /reload/i }).count();
    if (reloads > 0) {
      fail(
        `${String(reloads)} Reload control(s) are on screen beside the granted-but-unregistered ` +
          'banner. A reload cannot register a content script.',
      );
    }

    if (session.errors.length > 0) {
      fail(`the panel logged errors on the granted-but-unregistered state: ${session.errors.join(' | ')}`);
    }
  } finally {
    await session.close();
  }
}

/* -------------------------------------------------------------------------- */
/* Phase 2 — does real data actually render?                                   */
/* -------------------------------------------------------------------------- */

/** The malformed fixture's three validator errors, by the seq each is anchored to. */
const MALFORMED_ISSUE_SEQS = [5, 9, 10];

async function checkFixtures(browser: Browser, origin: string): Promise<void> {
  /* --- happy-run: fifteen rows, nothing annotated, badge silent ----------- */
  {
    const session = await openPanel(browser, origin, { scheme: 'light' });
    await importFixture(session.page, join(fixtureDir, 'happy-run.agui.jsonl'));
    await session.page.screenshot({ path: join(outDir, 'timeline-happy.png'), fullPage: true });

    const rows = await seqsOf(session.page, '.agui-event-row');
    if (rows.length !== 15) {
      fail(`happy-run rendered ${String(rows.length)} event rows, expected 15.`);
    }
    const annotated = await seqsOf(session.page, '.agui-event-row[data-severity]');
    if (annotated.length !== 0) {
      fail(`happy-run annotated rows ${annotated.join(', ')}; it is a clean capture.`);
    }
    const badge = (await session.page.textContent('.agui-issue-badge__count'))?.trim();
    if (badge !== '0 issues') {
      fail(`happy-run issue badge reads ${JSON.stringify(badge)}, expected "0 issues".`);
    }
    if (await session.page.isVisible('.agui-app__load-error')) {
      fail('happy-run raised a load error; every line of it decodes.');
    }

    // The Session tab keeps its drop zone mounted, so it is where the "every line decoded"
    // confirmation survives being looked at.
    await session.page.click('button[role="tab"][id="agui-tab-session"]');
    await session.page.waitForSelector('.agui-session');
    await session.page.screenshot({ path: join(outDir, 'session-happy.png'), fullPage: true });

    if (session.errors.length > 0) {
      fail(`importing happy-run logged errors: ${session.errors.join(' | ')}`);
    }
    await session.close();
  }

  /* --- malformed: three annotated rows, and the badge filters to them ----- */
  {
    const session = await openPanel(browser, origin, { scheme: 'dark' });
    await importFixture(session.page, join(fixtureDir, 'malformed.agui.jsonl'));
    await session.page.screenshot({ path: join(outDir, 'timeline-malformed.png'), fullPage: true });

    const annotated = await seqsOf(session.page, '.agui-event-row[data-severity]');
    if (annotated.join(',') !== MALFORMED_ISSUE_SEQS.join(',')) {
      fail(
        `malformed annotated seqs [${annotated.join(', ')}], expected ` +
          `[${MALFORMED_ISSUE_SEQS.join(', ')}]. The row tint is how a protocol error is visible ` +
          'in the timeline at all.',
      );
    }
    const badge = (await session.page.textContent('.agui-issue-badge__count'))?.trim();
    if (badge !== '3 issues') {
      fail(`malformed issue badge reads ${JSON.stringify(badge)}, expected "3 issues".`);
    }

    await session.page.click('.agui-issue-badge');
    await session.page.waitForFunction(
      () => document.querySelectorAll('.agui-event-row').length === 3,
      undefined,
      { timeout: 5000 },
    );
    const filtered = await seqsOf(session.page, '.agui-event-row');
    if (filtered.join(',') !== MALFORMED_ISSUE_SEQS.join(',')) {
      fail(
        `the issues-only filter left seqs [${filtered.join(', ')}], expected ` +
          `[${MALFORMED_ISSUE_SEQS.join(', ')}].`,
      );
    }
    await session.page.screenshot({
      path: join(outDir, 'timeline-malformed-filtered.png'),
      fullPage: true,
    });

    if (session.errors.length > 0) {
      fail(`importing malformed logged errors: ${session.errors.join(' | ')}`);
    }
    await session.close();
  }

  /* --- a partial decode must not look clean, from any tab ----------------- */
  {
    // One good line and one that is not JSON at all. The decoder is specified to keep going,
    // which is what makes a truncated capture openable — and what makes saying so mandatory.
    const partialPath = join(outDir, 'partial.agui.jsonl');
    writeFileSync(
      partialPath,
      `${readFileSync(join(fixtureDir, 'happy-run.agui.jsonl'), 'utf8')}{ not json\n`,
      'utf8',
    );

    const session = await openPanel(browser, origin, { scheme: 'dark' });
    await importFixture(session.page, partialPath);
    const onImport = (await session.page.textContent('.agui-app__load-error'))?.trim() ?? '';
    if (!/1 line could not be decoded/i.test(onImport)) {
      fail(
        'a partial decode did not say so on import; the shell alert read ' +
          `${JSON.stringify(onImport)}.`,
      );
    }

    // The drop zone that showed the per-line detail unmounts with the tab. The summary must not.
    await session.page.click('button[role="tab"][id="agui-tab-runs"]');
    await session.page.waitForSelector('.agui-runs');
    const afterSwitch = (await session.page.textContent('.agui-app__load-error'))?.trim() ?? '';
    if (!/1 line could not be decoded/i.test(afterSwitch)) {
      fail(
        'the partial-decode warning did not survive a tab switch — an incomplete capture would ' +
          'render exactly like a clean one from every tab but the one it was imported on.',
      );
    }
    await session.page.screenshot({ path: join(outDir, 'partial-import.png'), fullPage: true });

    if (session.errors.length > 0) {
      fail(`importing a partial capture logged errors: ${session.errors.join(' | ')}`);
    }
    await session.close();
  }
}

/* -------------------------------------------------------------------------- */
/* Phase 2a — Session's /info rows (§13 done-when #2)                          */
/* -------------------------------------------------------------------------- */

/** Open the Session tab and wait for it. */
async function openSession(page: Page): Promise<void> {
  await page.click('button[role="tab"][id="agui-tab-session"]');
  await page.waitForSelector('.agui-session');
}

/** The value beside a Session row's label, read from the rendered DOM. */
function sessionRow(page: Page, label: string): Promise<string> {
  return page.evaluate((wanted: string) => {
    const dt = [...document.querySelectorAll('.agui-session__label')].find(
      (el) => (el.textContent ?? '').trim() === wanted,
    );
    // 'MISSING' rather than '' so an absent row cannot be mistaken for an empty one — a check
    // that passed on a selector matching nothing is one of the three gate holes this project
    // has already found in itself.
    return dt === undefined ? 'MISSING' : ((dt.nextElementSibling as HTMLElement | null)?.innerText ?? '').trim();
  }, label);
}

interface AgentRow {
  id: string;
  text: string;
  descriptionKnown: boolean;
  descriptionColour: string;
  descriptionStyle: string;
}

/** Every agent the Session tab drew, as it is actually laid out and painted. */
function agentRows(page: Page): Promise<AgentRow[]> {
  return page.$$eval('.agui-session__agent', (els) =>
    els.map((el) => {
      const description = el.querySelector('.agui-session__agent-description');
      const style = description === null ? null : getComputedStyle(description);
      return {
        id: el.getAttribute('data-agent-id') ?? '?',
        text: ((el as HTMLElement).innerText || '').trim(),
        descriptionKnown: description?.getAttribute('data-known') === 'true',
        descriptionColour: style?.color ?? 'MISSING',
        descriptionStyle: style?.fontStyle ?? 'MISSING',
      };
    }),
  );
}

/**
 * The wording an absence must never use.
 *
 * `/info` is a CopilotKit runtime endpoint; an AG-UI app built without one never calls it, and
 * the production Angular deployment this panel was measured against is exactly that case — three
 * page loads, no `/info` request. Any of these words sends that user hunting a bug that is not
 * there. This project has already been corrected twice for signals that were technically correct
 * and practically misleading; this list is that lesson, enforced.
 */
const FAULT_WORDS =
  /\b(not detected|detection|failed|failure|error|unable|could not|missing|broken|none found|no agents)\b/i;

/**
 * Session's `/info` rows, in the two states that matter — and the second one matters more.
 *
 * The unit tests already assert the strings. What only a browser can say is whether the agent
 * list is VISIBLE and whether a description the runtime never wrote is drawn apart from one it
 * did. Both states are photographed because both are shipped.
 */
async function checkSession(browser: Browser, origin: string): Promise<void> {
  /* --- with agents: the criterion, on screen ----------------------------- */
  {
    const session = await openPanel(browser, origin, { scheme: 'light' });
    await importFixture(session.page, join(fixtureDir, 'copilotkit-info.agui.jsonl'));
    await openSession(session.page);
    await session.page.screenshot({ path: join(outDir, 'session-agents.png'), fullPage: true });

    const runtime = await sessionRow(session.page, 'Runtime');
    if (runtime !== 'version 1.52.1-next.1 — multi-route mode') {
      fail(
        `the Session Runtime row reads ${JSON.stringify(runtime)}, expected the version and the ` +
          'runtime mode requirements §4 asks for.',
      );
    }

    const agents = await agentRows(session.page);
    if (agents.length !== 2) {
      fail(
        `the Session tab drew ${String(agents.length)} agent rows for a capture whose header ` +
          'lists two. Done-when #2 is the agent list being on screen; an empty list is the ' +
          'criterion failing silently.',
      );
      await session.close();
      return;
    }
    if (agents.map((agent) => agent.id).join(',') !== 'a2ui_chat,default') {
      fail(
        `the Session tab listed agents [${agents.map((agent) => agent.id).join(', ')}], expected ` +
          'a2ui_chat and default — the ids a client addresses.',
      );
    }
    // The ids are not merely in the DOM, they are text a reader can see.
    const shown = await session.page.$eval('.agui-session', (el) => (el as HTMLElement).innerText);
    for (const id of ['a2ui_chat', 'default']) {
      if (!shown.includes(id)) {
        fail(`the agent id "${id}" is in the markup but not visible in the Session tab.`);
      }
    }
    if (!shown.includes('The runtime’s built-in agent.')) {
      fail('an agent description the runtime authored is not visible in the Session tab.');
    }

    /*
     * THE ASSERTION THIS ROW EXISTS FOR, beyond listing.
     *
     * The comparison is between two cells in the SAME position: `a2ui_chat` carries
     * `description: ""` — the Dojo's own measured value — and `default` carries real prose. An
     * absence drawn exactly like a value reads as something the runtime said. Same rule the Runs
     * table applies to a duration it cannot measure.
     */
    const absent = agents.find((agent) => !agent.descriptionKnown);
    const known = agents.find((agent) => agent.descriptionKnown);
    if (absent === undefined || known === undefined) {
      fail(
        'the Session agent list has no pair of a written and an unwritten description to ' +
          'compare. The fixture carries one of each.',
      );
    } else {
      if (!absent.text.includes('no description')) {
        fail(
          `an agent whose description the runtime left blank reads ${JSON.stringify(absent.text)}. ` +
            'An empty cell reads as a rendering bug rather than as an empty string.',
        );
      }
      if (
        absent.descriptionColour === known.descriptionColour &&
        absent.descriptionStyle === known.descriptionStyle
      ) {
        fail(
          `an unwritten description is drawn ${absent.descriptionColour} / ` +
            `${absent.descriptionStyle}, exactly like the written one beside it. Its rule did ` +
            'not reach the document.',
        );
      }
      if (absent.descriptionColour === 'rgba(0, 0, 0, 0)') {
        fail('the absent-description rule paints a transparent colour — it never reached it.');
      }
    }

    if (session.errors.length > 0) {
      fail(`the Session tab on a capture with /info metadata logged errors: ${session.errors.join(' | ')}`);
    }
    await session.close();
  }

  /* --- without: the honest empty state, which most users will see -------- */
  {
    const session = await openPanel(browser, origin, { scheme: 'dark' });
    // No import at all: a freshly opened panel, which is where a user of a non-CopilotKit AG-UI
    // app lands and stays.
    await openSession(session.page);
    await session.page.screenshot({ path: join(outDir, 'session-no-info.png'), fullPage: true });

    for (const label of ['Runtime', 'Agents']) {
      const value = await sessionRow(session.page, label);
      if (value === 'MISSING') {
        fail(
          `the Session tab has no "${label}" row at all. An absent row reads as "there is ` +
            'nothing to know", which is a different and false claim from "nothing was seen".',
        );
        continue;
      }
      if (!/no \/info response seen/i.test(value)) {
        fail(
          `the Session "${label}" row reads ${JSON.stringify(value)} with no /info response. It ` +
            'must say what was seen — nothing — rather than leave the reader to infer it.',
        );
      }
      if (!/CopilotKit runtime endpoint/i.test(value) || !/never calls it/i.test(value)) {
        fail(
          `the Session "${label}" row does not explain why an absent /info response is ordinary. ` +
            'Most AG-UI apps have no CopilotKit runtime and never emit one; a reader not told ' +
            'that reads the row as a finding about their app.',
        );
      }
      const fault = FAULT_WORDS.exec(value);
      if (fault !== null) {
        fail(
          `the Session "${label}" row words an ordinary absence as a fault: it contains ` +
            `${JSON.stringify(fault[0])} in ${JSON.stringify(value)}. Nothing detected the ` +
            'absence and nothing failed — the page simply never made the request.',
        );
      }
    }

    // No list, rather than an empty one: an empty `<ul>` reads as a runtime that answered with
    // nothing, which is a claim this panel has no evidence for.
    const stray = await agentRows(session.page);
    if (stray.length > 0) {
      fail(
        `the Session tab drew ${String(stray.length)} agent rows with no /info response at all ` +
          `([${stray.map((agent) => agent.id).join(', ')}]).`,
      );
    }

    if (session.errors.length > 0) {
      fail(`the empty Session /info state logged errors: ${session.errors.join(' | ')}`);
    }
    await session.close();
  }
}

/* -------------------------------------------------------------------------- */
/* Phase 2b — Messages (§9.4, design decisions M1–M5)                          */
/* -------------------------------------------------------------------------- */

/** Open the Messages tab and wait for it. */
async function openMessages(page: Page): Promise<void> {
  await page.click('button[role="tab"][id="agui-tab-messages"]');
  await page.waitForSelector('.agui-messages');
}

/** `kind:id` for every conversation row, in DOM order — M1's ordering, as rendered. */
function messageRows(page: Page): Promise<string[]> {
  return page.$$eval('[data-item-id]', (els) =>
    els.map(
      (el) =>
        `${el.getAttribute('data-item-kind') ?? '?'}:${el.getAttribute('data-item-id') ?? '?'}`,
    ),
  );
}

/**
 * Messages renders, in every state the design's §8 names.
 *
 * The unit tests already assert the markup. What only a browser can say is whether any of it is
 * VISIBLE: this project shipped a panel with no stylesheet at all, and a tab that renders nothing
 * is indistinguishable from a tab that renders correctly to every gate but this one. So the
 * assertions below are deliberately about paint — that the M2 verdict has a background of its
 * own, that a failed row is tinted differently from the row above it — rather than about the DOM.
 *
 * Live capture is the one §8 state not reachable here: it needs `chrome.runtime.connect` and a
 * service worker feeding records, which this harness has no way to produce. It is covered in
 * `messages.test.tsx` instead, which drives the tab with `source.kind === 'live'`.
 */
async function checkMessages(browser: Browser, origin: string): Promise<void> {
  /* --- empty: it explains itself rather than showing a blank pane --------- */
  {
    const session = await openPanel(browser, origin, { scheme: 'light' });
    await openMessages(session.page);
    const text = (await session.page.textContent('.agui-messages'))?.trim() ?? '';
    if (!/no runs to show/i.test(text)) {
      fail(`the empty Messages tab reads ${JSON.stringify(text)}, expected it to say so.`);
    }
    await session.page.screenshot({ path: join(outDir, 'messages-empty.png'), fullPage: true });
    if (session.errors.length > 0) {
      fail(`the empty Messages tab logged errors: ${session.errors.join(' | ')}`);
    }
    await session.close();
  }

  /* --- an imported capture: order, content, and the jump to Timeline ------ */
  {
    const session = await openPanel(browser, origin, { scheme: 'light' });
    await importFixture(session.page, join(fixtureDir, 'happy-run.agui.jsonl'));
    await openMessages(session.page);
    await session.page.screenshot({ path: join(outDir, 'messages-happy.png'), fullPage: true });

    const rows = await messageRows(session.page);
    if (rows.join(',') !== 'input:m_user_1,message:m_1,tool:tc_1') {
      fail(
        `Messages rendered rows [${rows.join(', ')}], expected the request turn, then m_1, then ` +
          'tc_1 at its position in time (M1).',
      );
    }

    // The reconstructed text, on screen. `innerText` rather than `textContent`: it is what a
    // reader can actually see, so a rule that hid the body would fail here.
    const shown = await session.page.$eval('.agui-messages', (el) => (el as HTMLElement).innerText);
    if (!shown.includes('The weather in Paris is sunny and 24 degrees.')) {
      fail('the assistant message is not visible in Messages — its text did not render.');
    }
    if (!shown.includes('arguments parsed')) {
      fail('the M2 arguments verdict is not visible on a clean tool call.');
    }

    // M5: the whole workflow, driven end to end.
    await session.page.click('button[aria-label="Show m_1 in Timeline"]');
    await session.page.waitForSelector('.agui-timeline');
    const selected = await seqsOf(session.page, '.agui-event-row[aria-selected="true"]');
    if (selected.join(',') !== '3') {
      fail(
        `clicking through from m_1 selected seqs [${selected.join(', ')}] in Timeline, expected ` +
          '[3] — the first of its contentSeqs (M5).',
      );
    }
    const scope = (await session.page.textContent('.agui-run-selector__trigger'))?.trim() ?? '';
    if (!scope.includes('r_happy')) {
      fail(
        `the jump from Messages left the run scope reading ${JSON.stringify(scope)}. Without the ` +
          'scope the frame can be filtered off screen the moment the user arrives.',
      );
    }
    await session.page.screenshot({
      path: join(outDir, 'messages-located.png'),
      fullPage: true,
    });

    if (session.errors.length > 0) {
      fail(`Messages on an imported capture logged errors: ${session.errors.join(' | ')}`);
    }
    await session.close();
  }

  /* --- a run carrying issues: M2's failure, M3's reasoning, M4's streaming - */
  {
    const session = await openPanel(browser, origin, { scheme: 'dark' });
    await importFixture(session.page, join(fixtureDir, 'messages-edge.agui.jsonl'));
    await openMessages(session.page);
    await session.page.screenshot({ path: join(outDir, 'messages-edge.png'), fullPage: true });

    /*
     * Every helper here is an inline arrow passed straight to `map`. A named local — even
     * `const read = (el) => …` — is rewritten by esbuild's `keepNames` into a call to `__name`,
     * which does not exist in the page. `checkUnreachableControls` above hit the same wall.
     */
    const [failedRow, chipBackground, plainRow, flagBackground] = await session.page.evaluate(() =>
      [
        '[data-args="failed"]',
        '[data-args="failed"] .agui-tool__status',
        '.agui-msg',
        '.agui-msg__flag[data-flag="streaming"]',
      ].map((selector) => {
        const el = document.querySelector(selector);
        return el === null ? 'MISSING' : getComputedStyle(el).backgroundColor;
      }),
    );
    const [chipColour, bodyColour] = await session.page.evaluate(() =>
      ['[data-args="failed"] .agui-tool__status', 'body'].map((selector) => {
        const el = document.querySelector(selector);
        return el === null ? 'MISSING' : getComputedStyle(el).color;
      }),
    );
    const paint = {
      failedRow: failedRow ?? 'MISSING',
      chipBackground: chipBackground ?? 'MISSING',
      chipColour: chipColour ?? 'MISSING',
      plainRow: plainRow ?? 'MISSING',
      flagBackground: flagBackground ?? 'MISSING',
      bodyColour: bodyColour ?? 'MISSING',
    };

    if (paint.failedRow === 'MISSING') {
      fail('no tool call is marked [data-args="failed"] on the messages-edge capture (M2).');
    } else if (paint.failedRow === paint.plainRow) {
      fail(
        `a tool call whose arguments never parsed is drawn on ${paint.failedRow}, exactly like ` +
          'the message row above it. M2 calls this "the bug this tab exists to make obvious"; ' +
          'an untinted row is not obvious at all.',
      );
    }
    if (paint.chipBackground === 'rgba(0, 0, 0, 0)' || paint.chipColour === paint.bodyColour) {
      fail(
        `the "arguments never parsed" chip is unstyled (background ${paint.chipBackground}, ` +
          `colour ${paint.chipColour} against body ${paint.bodyColour}).`,
      );
    }
    if (paint.flagBackground === 'MISSING' || paint.flagBackground === 'rgba(0, 0, 0, 0)') {
      fail(
        `M4's streaming flag has background ${paint.flagBackground} — a message that never ` +
          'closed is rendered exactly like a complete one.',
      );
    }

    const collapsed = await session.page.$eval('.agui-messages', (el) => (el as HTMLElement).innerText);
    if (!collapsed.includes('arguments never parsed') || !collapsed.includes('streaming')) {
      fail('M2 and M4 do not state themselves in the collapsed rows.');
    }
    // M3: the reasoning body is not merely hidden, it is not built.
    if (collapsed.includes('The user asked for Paris')) {
      fail('the reasoning body is rendered before it is asked for (M3 collapses it by default).');
    }
    await session.page.click('button[aria-label="Reasoning m_think"]');
    await session.page.waitForSelector('[data-testid="content-m_think"]');
    const expanded = await session.page.$eval('.agui-messages', (el) => (el as HTMLElement).innerText);
    if (!expanded.includes('The user asked for Paris')) {
      fail('expanding the reasoning message did not reveal its content.');
    }
    await session.page.screenshot({
      path: join(outDir, 'messages-edge-expanded.png'),
      fullPage: true,
    });

    if (session.errors.length > 0) {
      fail(`Messages on a run carrying issues logged errors: ${session.errors.join(' | ')}`);
    }
    await session.close();
  }

  /* --- a redacted capture, produced by the real export and re-imported ---- */
  {
    const producer = await openPanel(browser, origin, { scheme: 'light' });
    await importFixture(producer.page, join(fixtureDir, 'happy-run.agui.jsonl'));
    await producer.page.click('button[role="tab"][id="agui-tab-session"]');
    await producer.page.waitForSelector('.agui-export');
    await producer.page.click('.agui-export__groups button:has-text("Redact everything")');
    const saved = await clickAndSave(
      producer.page,
      'button:has-text("Download capture")',
      'Messages (redacted)',
    );
    await producer.close();
    if (saved === null) return;

    const redactedPath = join(outDir, 'messages-redacted.agui.jsonl');
    writeFileSync(redactedPath, saved.text, 'utf8');

    const session = await openPanel(browser, origin, { scheme: 'dark' });
    await importFixture(session.page, redactedPath);
    await openMessages(session.page);
    await session.page.screenshot({ path: join(outDir, 'messages-redacted.png'), fullPage: true });

    const shown = await session.page.$eval('.agui-messages', (el) => (el as HTMLElement).innerText);
    if (shown.includes('The weather in Paris')) {
      fail('a redacted capture renders the original message text in Messages.');
    }
    if (!shown.includes('«redacted:')) {
      fail(
        'a redacted capture shows no placeholder in Messages — a turn drawn blank is ' +
          'indistinguishable from a turn that was never sent.',
      );
    }
    if (!shown.includes('get_weather')) {
      fail('a redacted capture lost the tool name; §11 keeps structure, ids and ordering.');
    }
    /*
     * The single most important thing this tab must not do to a shared bug report.
     *
     * `«redacted: 16 chars»` is not JSON, so a redacted capture's tool arguments genuinely do
     * not parse. Reporting that as "arguments never parsed" would send the colleague the file
     * was shared with hunting a protocol bug the redactor caused.
     */
    if (!shown.includes('arguments redacted') || shown.includes('arguments never parsed')) {
      fail(
        'a redacted capture reports its tool arguments as a parse failure. That is a finding ' +
          'about the exporter, presented as a finding about the user’s agent.',
      );
    }

    /*
     * THE SAME CLAIM, ON THE SURFACES THE RECIPIENT ACTUALLY READS.
     *
     * `happy-run` is clean. Its redacted export is the file a colleague is handed, and they see
     * the badge and the run heading long before they open a tool call's arguments. Messages was
     * honest here while the badge, the heading and the Timeline tint all asserted
     * `tool-args-not-json` — an error the redactor caused. A tab that declines the claim while
     * the toolbar above it makes the claim is not a fix; this is the assertion that the two
     * halves say one thing.
     */
    const runIssues = await session.page.$('[data-testid="run-issues-r_happy"]');
    if (runIssues !== null) {
      const text = ((await runIssues.innerText()) || '').trim();
      fail(
        `the Messages run heading on a redacted CLEAN capture reads ${JSON.stringify(text)}. ` +
          'The run it was exported from had no issues at all.',
      );
    }

    await session.page.click('button[role="tab"][id="agui-tab-timeline"]');
    await session.page.waitForSelector('.agui-timeline');
    await session.page.screenshot({
      path: join(outDir, 'timeline-redacted.png'),
      fullPage: true,
    });

    const redactedBadge = (await session.page.textContent('.agui-issue-badge__count'))?.trim();
    if (redactedBadge !== '0 issues') {
      fail(
        `a redacted export of the CLEAN happy-run capture shows ${JSON.stringify(redactedBadge)} ` +
          'in the issue badge. Redaction removes evidence; it must not add findings. The reader ' +
          'of a shared bug report never sees the export-time warning — the file is all they get.',
      );
    }
    const redactedTone = await session.page.getAttribute('.agui-issue-badge', 'data-tone');
    if (redactedTone !== 'none') {
      fail(
        `the issue badge on a redacted clean capture has tone ${JSON.stringify(redactedTone)}, ` +
          'expected "none". The one red thing in the panel always means a protocol error.',
      );
    }
    const redactedRows = await seqsOf(session.page, '.agui-event-row[data-severity]');
    if (redactedRows.length !== 0) {
      fail(
        `a redacted export of the clean happy-run capture tints seqs [${redactedRows.join(', ')}] ` +
          'in the Timeline. The row tint is an accusation about the frame it sits on.',
      );
    }

    if (session.errors.length > 0) {
      fail(`Messages on a redacted capture logged errors: ${session.errors.join(' | ')}`);
    }
    await session.close();
  }
}

/* -------------------------------------------------------------------------- */
/* Phase 2c — State (§9.3, design decisions S1–S4)                             */
/* -------------------------------------------------------------------------- */

/** Open the State tab and wait for it. */
async function openState(page: Page): Promise<void> {
  await page.click('button[role="tab"][id="agui-tab-state"]');
  await page.waitForSelector('.agui-state');
}

interface Tick {
  index: number;
  failed: boolean;
  kind: string;
  /** Centre of the tick in page pixels, and the track it sits in. */
  centreX: number;
  trackLeft: number;
  trackWidth: number;
  background: string;
}

/**
 * Every scrubber position as it is actually laid out and painted.
 *
 * Geometry, not markup. §9.3's requirement is that a failed patch is marked "at its position on
 * the scrubber", and a `data-failed` attribute proves neither half of that: the unit tests already
 * assert the attribute, and a strip whose ticks all stacked at x=0, or whose failed rule never
 * reached the document, would satisfy every one of them while showing the reader nothing.
 */
function scrubberTicks(page: Page): Promise<Tick[]> {
  return page.$$eval('.agui-scrub__tick', (els) =>
    els.map((el) => {
      const box = el.getBoundingClientRect();
      const track = el.parentElement?.getBoundingClientRect();
      return {
        index: Number(el.getAttribute('data-index') ?? '-1'),
        failed: el.getAttribute('data-failed') === 'true',
        kind: el.getAttribute('data-kind') ?? '?',
        centreX: box.left + box.width / 2,
        trackLeft: track?.left ?? 0,
        trackWidth: track?.width ?? 0,
        background: getComputedStyle(el).backgroundColor,
      };
    }),
  );
}

/**
 * State renders, in every state design §8 names.
 *
 * The load-bearing assertion is S3: that a failed patch is VISIBLE, in red, at the position on the
 * scrubber where it happened. Everything about that claim is invisible to every other gate — the
 * unit tests see the attribute but not the paint, and `verify:build` sees neither.
 *
 * Live capture is the one §8 state not reachable here: it needs `chrome.runtime.connect` and a
 * service worker feeding records. It is covered in `state.test.tsx`, which drives the tab with
 * `source.kind === 'live'`.
 */
async function checkState(browser: Browser, origin: string): Promise<void> {
  /* --- empty: it explains itself rather than showing a blank pane --------- */
  {
    const session = await openPanel(browser, origin, { scheme: 'light' });
    await openState(session.page);
    const text = (await session.page.textContent('.agui-state'))?.trim() ?? '';
    if (!/no runs to show/i.test(text)) {
      fail(`the empty State tab reads ${JSON.stringify(text)}, expected it to say so.`);
    }
    await session.page.screenshot({ path: join(outDir, 'state-empty.png'), fullPage: true });
    if (session.errors.length > 0) {
      fail(`the empty State tab logged errors: ${session.errors.join(' | ')}`);
    }
    await session.close();
  }

  /* --- a run whose state broke twice, mid-timeline (S1, S2, S3) ----------- */
  {
    const session = await openPanel(browser, origin, { scheme: 'dark' });
    await importFixture(session.page, join(fixtureDir, 'state-edge.agui.jsonl'));
    await openState(session.page);
    await session.page.screenshot({ path: join(outDir, 'state-edge.png'), fullPage: true });

    const ticks = await scrubberTicks(session.page);
    if (ticks.length !== 7) {
      fail(`the scrubber drew ${String(ticks.length)} positions for a 7-frame timeline (S1).`);
    }

    // Laid out along the track, left to right. Ticks that all shared an x would carry no
    // positional information at all, which is the whole of S3.
    const ordered = ticks.every((tick, i) => i === 0 || tick.centreX > (ticks[i - 1]?.centreX ?? 0));
    if (!ordered) {
      fail(
        `the scrubber's positions are not laid out left to right: centres ` +
          `[${ticks.map((tick) => Math.round(tick.centreX)).join(', ')}]. A strip whose ticks ` +
          'share an x marks nothing "at its position".',
      );
    }

    const failedIndices = ticks.filter((tick) => tick.failed).map((tick) => tick.index);
    if (failedIndices.join(',') !== '3,5') {
      fail(
        `the scrubber marked positions [${failedIndices.join(', ')}] failed, expected [3, 5] — ` +
          'the state-edge capture refuses a patch at frame 4 and again at frame 6 of 7.',
      );
    }

    const firstFailed = ticks.find((tick) => tick.failed);
    /*
     * The comparison has to be against a position of the SAME kind.
     *
     * Measured, by deleting the `[data-failed='true']` rule and re-running this gate: a failed
     * delta tick reverts to the plain tick background, which still differs from the SNAPSHOT
     * tick's — so comparing against "the first surviving position" passed a panel with no red in
     * it at all. Every surviving delta is the honest reference.
     */
    const survivingDeltas = ticks.filter((tick) => !tick.failed && tick.kind === 'delta');
    const firstOk = survivingDeltas[0];
    if (firstFailed === undefined || firstOk === undefined) {
      fail('the state-edge scrubber has no failed position, or no surviving delta, to compare.');
    } else {
      // The point of §9.3, measured: the mark is where the failure happened, not summarized at
      // the end. Frame 4 of 7 sits just past the middle of the track.
      const fraction =
        firstFailed.trackWidth === 0
          ? -1
          : (firstFailed.centreX - firstFailed.trackLeft) / firstFailed.trackWidth;
      if (fraction < 0.3 || fraction > 0.7) {
        fail(
          `the first failed position sits ${(fraction * 100).toFixed(0)}% along the scrubber, ` +
            'expected the middle third. Frame 4 of 7 is where state broke; a mark anywhere else ' +
            'is a mark the reader has to scrub to interpret.',
        );
      }
      const clash = survivingDeltas.find((tick) => tick.background === firstFailed.background);
      if (clash !== undefined) {
        fail(
          `a failed position is painted ${firstFailed.background}, exactly like position ` +
            `${String(clash.index)}, whose patch applied. §9.3 asks for failed patches marked RED ` +
            'at their position; an unmarked tick is indistinguishable from a clean timeline.',
        );
      }
      if (
        firstFailed.background === 'rgba(0, 0, 0, 0)' ||
        firstFailed.background === 'transparent'
      ) {
        fail('the failed scrubber position has no background at all — its rule did not reach it.');
      }
    }

    // The headline, before anything is clicked.
    const headline = await session.page.$eval('.agui-state', (el) => (el as HTMLElement).innerText);
    if (!headline.includes('2 failed patches')) {
      fail('the State tab does not say how many patches failed before the reader scrubs.');
    }
    // S1: the tab opens on the latest frame, which is the current reconstructed state (§9.3).
    if (!headline.includes('Frame 7 of 7')) {
      fail(`the State tab did not open on the current state; it reads ${JSON.stringify(headline)}.`);
    }

    /* --- S2: scrub to the failure and read what broke --------------------- */
    await session.page.click('.agui-scrub__tick[data-index="3"]');
    await session.page.waitForSelector('[data-testid="failure-r_state"]');
    await session.page.screenshot({ path: join(outDir, 'state-failed-frame.png'), fullPage: true });

    const atFailure = await session.page.$eval(
      '.agui-state',
      (el) => (el as HTMLElement).innerText,
    );
    if (!/operation 2 of 2 failed/i.test(atFailure)) {
      fail(
        'the failed frame does not name WHICH operation failed. The patch has two ops and only ' +
          'the second is the bug (S2).',
      );
    }
    if (!/did not advance/i.test(atFailure)) {
      fail(
        'the failed frame does not say state did not advance past it. The document shown is the ' +
          'PREVIOUS frame’s by design, and a reader who took it for this patch’s result ' +
          'would be reading a document the patch never produced.',
      );
    }
    if (!atFailure.includes('/missing/child')) {
      fail('the failing op’s path is not on screen at the failed frame.');
    }

    const [failedOp, okOp] = await session.page.evaluate(() =>
      ['.agui-op[data-failed="true"]', '.agui-op[data-failed="false"]'].map((selector) => {
        const el = document.querySelector(selector);
        return el === null ? 'MISSING' : getComputedStyle(el).backgroundColor;
      }),
    );
    if (failedOp === 'MISSING' || failedOp === okOp) {
      fail(
        `the op that failed is painted ${String(failedOp)} and the one that applied ` +
          `${String(okOp)}. S2 marks the failing op in place; an unmarked one leaves the reader ` +
          'to count.',
      );
    }

    /* --- S1: scrubbing back really changes the document ------------------- */
    await session.page.click('.agui-scrub__tick[data-index="0"]');
    await session.page.waitForSelector('[data-testid="frame-r_state"][data-kind="snapshot"]');
    const atSnapshot = await session.page.$eval(
      '.agui-state__doc',
      (el) => (el as HTMLElement).innerText,
    );
    if (!atSnapshot.includes('"Ada"') || atSnapshot.includes('"Grace"')) {
      fail(
        'scrubbing back to the snapshot did not change the document: it should show "Ada", the ' +
          'name before frame 7 replaced it with "Grace". A scrubber that does not scrub is the ' +
          'tab doing nothing.',
      );
    }
    await session.page.screenshot({ path: join(outDir, 'state-snapshot.png'), fullPage: true });

    /* --- forced colours: the shown position is still marked ---------------- */
    // They repaint every background and drop every shadow, so a mark made of either disappears.
    await session.page.emulateMedia({ forcedColors: 'active' });
    const [shown, other] = await session.page.evaluate(() => {
      // The focus ring is an outline too, and would stand in for a missing mark.
      (document.activeElement as HTMLElement | null)?.blur();
      return ['true', 'false'].map((checked) => {
        const tick = document.querySelector(`.agui-scrub__tick[aria-checked="${checked}"]`)!;
        const { outlineStyle, outlineWidth, borderTopWidth, borderTopStyle } = getComputedStyle(tick);
        return [outlineStyle, outlineWidth, borderTopWidth, borderTopStyle].join(' ');
      });
    });
    if (shown === other) {
      fail(`with forced colours on, the position being shown is drawn like every other one (${String(shown)}).`);
    }
    await session.page.locator('.agui-scrub').first().screenshot({ path: join(outDir, 'state-forced-colors.png') });
    await session.page.emulateMedia({ forcedColors: 'none' });

    if (session.errors.length > 0) {
      fail(`State on a run whose patches failed logged errors: ${session.errors.join(' | ')}`);
    }
    await session.close();
  }

  /* --- the malformed golden fixture: two frames, the second refused ------- */
  {
    const session = await openPanel(browser, origin, { scheme: 'light' });
    await importFixture(session.page, join(fixtureDir, 'malformed.agui.jsonl'));
    await openState(session.page);
    await session.page.screenshot({ path: join(outDir, 'state-malformed.png'), fullPage: true });

    const ticks = await scrubberTicks(session.page);
    const shape = ticks.map((tick) => `${tick.kind}:${tick.failed ? 'failed' : 'ok'}`).join(',');
    if (shape !== 'snapshot:ok,delta:failed') {
      fail(
        `the malformed capture's scrubber reads [${shape}], expected the snapshot at seq 8 ` +
          'followed by the refused delta at seq 9 — the bad patch path done-when #5 counts.',
      );
    }
    if (session.errors.length > 0) {
      fail(`State on the malformed capture logged errors: ${session.errors.join(' | ')}`);
    }
    await session.close();
  }

  /* --- a redacted capture, produced by the real export and re-imported ---- */
  {
    const producer = await openPanel(browser, origin, { scheme: 'light' });
    await importFixture(producer.page, join(fixtureDir, 'state-edge.agui.jsonl'));
    await producer.page.click('button[role="tab"][id="agui-tab-session"]');
    await producer.page.waitForSelector('.agui-export');
    await producer.page.click('.agui-export__groups button:has-text("Redact everything")');
    const saved = await clickAndSave(
      producer.page,
      'button:has-text("Download capture")',
      'State (redacted)',
    );
    await producer.close();
    if (saved === null) return;

    const redactedPath = join(outDir, 'state-redacted.agui.jsonl');
    writeFileSync(redactedPath, saved.text, 'utf8');

    const session = await openPanel(browser, origin, { scheme: 'dark' });
    await importFixture(session.page, redactedPath);
    await openState(session.page);
    await session.page.screenshot({ path: join(outDir, 'state-redacted.png'), fullPage: true });

    const shown = await session.page.$eval('.agui-state', (el) => (el as HTMLElement).innerText);
    if (shown.includes('Ada') || shown.includes('Grace')) {
      fail('a redacted capture renders the original state values in State.');
    }
    if (!shown.includes('«redacted:')) {
      fail('a redacted capture shows no placeholder in State — the tree renders as though empty.');
    }
    /*
     * The single most important thing this tab must not do to a shared bug report.
     *
     * A tree rebuilt from redacted patches is structurally real and semantically flat: measured
     * on this fixture, `counter` goes 0 -> 1 -> (2, refused) and every one of those renders as
     * `«redacted: 1 chars»`. A reader not told would scrub the timeline, see no change, and
     * conclude the patches had no effect.
     */
    if (!/placeholder/i.test(shown) || !/what it changed to/i.test(shown)) {
      fail(
        'a redacted capture does not say its values are placeholders. A state tree whose values ' +
          'are all «redacted: N chars» is presented as the state that was on the wire.',
      );
    }
    // §11 keeps structure, so the paths and the patch failures are still real evidence. Read at
    // the failed frame, since the tab opens on the latest one and only its own ops are mounted.
    await session.page.click('.agui-scrub__tick[data-index="3"]');
    await session.page.waitForSelector('[data-testid="failure-r_state"]');
    const atFailure = await session.page.$eval(
      '.agui-state',
      (el) => (el as HTMLElement).innerText,
    );
    if (!atFailure.includes('/missing/child')) {
      fail('a redacted capture lost its JSON Pointer paths; §11 keeps structure and ordering.');
    }
    if (!/operation 2 of 2 failed/i.test(atFailure)) {
      fail('a redacted capture no longer names which op failed — the bug report lost its subject.');
    }
    const failedIndices = (await scrubberTicks(session.page))
      .filter((tick) => tick.failed)
      .map((tick) => tick.index);
    if (failedIndices.join(',') !== '3,5') {
      fail(
        `a redacted capture marked positions [${failedIndices.join(', ')}] failed, expected ` +
          '[3, 5]. Paths survive redaction, so a path-based patch failure must survive with them ' +
          '— that is what makes the shared file a usable bug report.',
      );
    }

    if (session.errors.length > 0) {
      fail(`State on a redacted capture logged errors: ${session.errors.join(' | ')}`);
    }
    await session.close();
  }
}

/* -------------------------------------------------------------------------- */
/* Phase 2d — Runs (§9.2, design decisions R1–R3)                              */
/* -------------------------------------------------------------------------- */

/** Open the Runs tab and wait for it. */
async function openRuns(page: Page): Promise<void> {
  await page.click('button[role="tab"][id="agui-tab-runs"]');
  await page.waitForSelector('.agui-runs');
}

interface RunCell {
  column: string;
  text: string;
  known: boolean;
  tone: string;
  outcome: string;
  /** Laid-out position, so "there are columns" is measured rather than assumed. */
  left: number;
  colour: string;
  fontStyle: string;
}

interface RunRowShot {
  runId: string;
  outcome: string;
  redacted: boolean;
  current: boolean;
  top: number;
  cells: RunCell[];
}

/**
 * Every row of the table as it is actually laid out and painted.
 *
 * Geometry and computed colour, not markup. The unit tests already assert the attributes; what
 * only a browser can say is whether the eight cells land in eight columns, and whether a cell
 * reporting an ABSENCE is drawn differently from the measurements beside it. A panel whose Runs
 * stylesheet never loaded satisfies every other gate in this repository.
 */
function runTable(page: Page): Promise<RunRowShot[]> {
  return page.$$eval('.agui-runs__row', (rows) =>
    rows.map((row) => {
      const box = row.getBoundingClientRect();
      return {
        runId: row.getAttribute('data-run-id') ?? '?',
        outcome: row.getAttribute('data-outcome') ?? '?',
        redacted: row.getAttribute('data-redacted') === 'true',
        current: row.getAttribute('aria-current') === 'true',
        top: box.top,
        cells: [...row.querySelectorAll('.agui-runs__cell')].map((cell) => {
          const style = getComputedStyle(cell);
          return {
            column: cell.getAttribute('data-column') ?? '?',
            text: ((cell as HTMLElement).innerText || '').trim(),
            known: cell.getAttribute('data-known') !== 'false',
            tone: cell.getAttribute('data-tone') ?? '',
            outcome: cell.getAttribute('data-outcome') ?? '',
            left: cell.getBoundingClientRect().left,
            colour: style.color,
            fontStyle: style.fontStyle,
          };
        }),
      };
    }),
  );
}

function headerColumns(page: Page): Promise<{ column: string; left: number }[]> {
  return page.$$eval('.agui-runs__th', (els) =>
    els.map((el) => ({
      column: el.getAttribute('data-column') ?? '?',
      left: el.getBoundingClientRect().left,
    })),
  );
}

/** The one cell of a row, by column. */
function cellOf(row: RunRowShot | undefined, column: string): RunCell | undefined {
  return row?.cells.find((cell) => cell.column === column);
}

function rowOf(rows: RunRowShot[], runId: string): RunRowShot | undefined {
  return rows.find((row) => row.runId === runId);
}

/**
 * Runs renders, in every state design §8 names.
 *
 * The load-bearing assertion is R1's: a cell whose value is NOT KNOWN — a run still going has no
 * duration, an orphaned run has no start to measure from, a run that emitted no text has no first
 * token — must not be drawn like the measurements beside it. Everything about that claim is
 * invisible to every other gate.
 *
 * Live capture is the one §8 state not reachable here: it needs `chrome.runtime.connect` and a
 * service worker feeding records, and it is the ONLY way to reach `outcome: 'running'` at all —
 * the import path closes every connection, which turns an unterminated run into `aborted`. It is
 * covered in `runs.test.tsx`, which drives the tab with `source.kind === 'live'`.
 */
async function checkRuns(browser: Browser, origin: string): Promise<void> {
  /* --- empty: it explains itself rather than showing a bare header --------- */
  {
    const session = await openPanel(browser, origin, { scheme: 'light' });
    await openRuns(session.page);
    const text = (await session.page.textContent('.agui-runs'))?.trim() ?? '';
    if (!/no runs to show/i.test(text)) {
      fail(`the empty Runs tab reads ${JSON.stringify(text)}, expected it to say so.`);
    }
    if (await session.page.isVisible('.agui-runs__head')) {
      fail('the empty Runs tab draws a header row over nothing, which reads as a broken table.');
    }
    await session.page.screenshot({ path: join(outDir, 'runs-empty.png'), fullPage: true });
    if (session.errors.length > 0) {
      fail(`the empty Runs tab logged errors: ${session.errors.join(' | ')}`);
    }
    await session.close();
  }

  /* --- four runs, four outcomes: the table, painted (R1, R3) -------------- */
  let originalIssueCounts: Record<string, string> = {};
  {
    const session = await openPanel(browser, origin, { scheme: 'dark' });
    await importFixture(session.page, join(fixtureDir, 'runs-edge.agui.jsonl'));
    await openRuns(session.page);
    await session.page.screenshot({ path: join(outDir, 'runs-edge.png'), fullPage: true });

    const rows = await runTable(session.page);
    const ids = rows.map((row) => row.runId);
    if (ids.join(',') !== 'r_alpha,r_beta,r_gamma,__orphaned__') {
      fail(
        `the Runs table drew rows [${ids.join(', ')}], expected the four runs of runs-edge in ` +
          'capture order.',
      );
    }
    originalIssueCounts = Object.fromEntries(
      rows.map((row) => [row.runId, cellOf(row, 'issues')?.text ?? 'MISSING']),
    );

    /* --- the columns are columns ---------------------------------------- */
    const headers = await headerColumns(session.page);
    if (headers.map((header) => header.column).join(',') !== 'run,thread,agent,outcome,duration,ttft,events,issues') {
      fail(
        `the Runs header reads [${headers.map((header) => header.column).join(', ')}], expected ` +
          '§9.2’s columns behind the run id.',
      );
    }
    const first = rows[0];
    if (first === undefined) {
      fail('the Runs table drew no rows at all on the runs-edge capture.');
    } else {
      const ordered = first.cells.every(
        (cell, i) => i === 0 || cell.left > (first.cells[i - 1]?.left ?? Infinity),
      );
      if (!ordered) {
        fail(
          `a Runs row's cells are not laid out left to right: lefts ` +
            `[${first.cells.map((cell) => Math.round(cell.left)).join(', ')}]. Cells that share an ` +
            'x are a table whose grid never reached it.',
        );
      }
      // The header and the rows share one column declaration. If they stop agreeing, every
      // heading sits over the wrong data — worse than no heading at all.
      for (const cell of first.cells) {
        const header = headers.find((candidate) => candidate.column === cell.column);
        if (header === undefined || Math.abs(header.left - cell.left) > 1) {
          fail(
            `the "${cell.column}" heading sits at x=${String(Math.round(header?.left ?? -1))} but ` +
              `its cells at x=${String(Math.round(cell.left))}.`,
          );
        }
      }
    }

    /* --- R3: it is the virtual list doing this --------------------------- */
    const sizer = await session.page.$eval('.agui-runs__body .agui-vlist__sizer', (el) =>
      Math.round(el.getBoundingClientRect().height),
    ).catch(() => -1);
    if (sizer !== 4 * 24) {
      fail(
        `the Runs body's virtual-list sizer is ${String(sizer)}px for 4 rows of 24px. R3 requires ` +
          'the table go through common/virtual-list, whose sizer carries the whole scroll height.',
      );
    }

    /* --- R1: the values are real ----------------------------------------- */
    const alpha = rowOf(rows, 'r_alpha');
    const expected: [string, string][] = [
      ['thread', 't_alpha'],
      ['agent', 'weather-agent'],
      ['outcome', 'finished'],
      ['duration', '200ms'],
      ['ttft', '140ms'],
      ['events', '5'],
      ['issues', '0'],
    ];
    for (const [column, want] of expected) {
      const got = cellOf(alpha, column)?.text ?? 'MISSING';
      if (got !== want) {
        fail(`r_alpha's ${column} cell reads ${JSON.stringify(got)}, expected ${JSON.stringify(want)}.`);
      }
    }

    /*
     * THE ASSERTION THIS TAB EXISTS FOR.
     *
     * The comparison has to be against a cell in the SAME COLUMN. Measured, by deleting the
     * `[data-known='false']` rule and re-running this gate: an unknown cell reverts to the row's
     * own colour, which still differs from the muted heading and from the toned issue count — so
     * comparing against anything else passes a panel in which an absence is drawn exactly like a
     * measurement. r_alpha's duration is a number; the orphan's is not.
     */
    const knownDuration = cellOf(alpha, 'duration');
    const absentDuration = cellOf(rowOf(rows, '__orphaned__'), 'duration');
    if (knownDuration === undefined || absentDuration === undefined) {
      fail('the Runs table has no duration cell to compare a known value against an absent one.');
    } else {
      if (absentDuration.text !== 'no run start') {
        fail(
          `the orphaned run's duration reads ${JSON.stringify(absentDuration.text)}. It has no ` +
            'RUN_STARTED, so there is no start to measure from — and no number to print.',
        );
      }
      if (
        absentDuration.colour === knownDuration.colour &&
        absentDuration.fontStyle === knownDuration.fontStyle
      ) {
        fail(
          `a cell reporting an ABSENCE is drawn ${absentDuration.colour} / ` +
            `${absentDuration.fontStyle}, exactly like the measured duration in the same column. ` +
            'R1 asks for the absence rendered honestly; a cell that looks like every other is ' +
            'read as a value the panel computed.',
        );
      }
      if (absentDuration.colour === 'rgba(0, 0, 0, 0)') {
        fail('the absent-value rule paints a transparent colour — it did not reach the document.');
      }
    }

    // The other two absences, in words, on screen.
    const shown = await session.page.$eval('.agui-runs', (el) => (el as HTMLElement).innerText);
    if (!shown.includes('no text')) {
      fail(
        'no run reports "no text" for TTFT. r_beta ran a tool and emitted no token at all, and ' +
          'the honest report of that is not 0ms.',
      );
    }
    if (!shown.includes('not reported')) {
      fail('no run reports its agent as "not reported"; three of the four carried no agentId.');
    }

    /* --- the outcomes are distinguishable -------------------------------- */
    const outcomes = rows.map((row) => cellOf(row, 'outcome')).filter((cell) => cell !== undefined);
    if (outcomes.map((cell) => cell.text).join(',') !== 'finished,error,aborted,orphaned') {
      fail(
        `the outcome column reads [${outcomes.map((cell) => cell.text).join(', ')}], expected ` +
          'finished, error, aborted, orphaned.',
      );
    }
    const finishedOutcome = outcomes[0];
    const errorOutcome = outcomes[1];
    if (
      finishedOutcome !== undefined &&
      errorOutcome !== undefined &&
      finishedOutcome.colour === errorOutcome.colour
    ) {
      fail(
        `a run that ERRORED is painted ${errorOutcome.colour}, exactly like one that finished. ` +
          'The outcome column is the first thing a reader scans.',
      );
    }

    /* --- the issue count is toned by the worst issue on the run ---------- */
    const cleanIssues = cellOf(alpha, 'issues');
    const brokenIssues = cellOf(rowOf(rows, 'r_gamma'), 'issues');
    if (cleanIssues === undefined || brokenIssues === undefined) {
      fail('the Runs table drew no issue cells to compare.');
    } else {
      if (brokenIssues.text !== '2' || cleanIssues.text !== '0') {
        fail(
          `the issue counts read r_alpha=${cleanIssues.text}, r_gamma=${brokenIssues.text}, ` +
            'expected 0 and 2.',
        );
      }
      if (brokenIssues.colour === cleanIssues.colour) {
        fail(
          `a run carrying two validator issues has its count painted ${brokenIssues.colour}, ` +
            'exactly like a clean run’s zero. The count is the reason to click the row.',
        );
      }
    }

    /* --- R2: clicking a row really lands on Timeline, scoped ------------- */
    await session.page.click('[data-testid="run-row-r_gamma"]');
    await session.page.waitForSelector('.agui-timeline');
    const selected = await seqsOf(session.page, '.agui-event-row[aria-selected="true"]');
    if (selected.join(',') !== '11') {
      fail(
        `clicking the r_gamma row selected seqs [${selected.join(', ')}] in Timeline, expected ` +
          '[11] — its first record (R2).',
      );
    }
    const scope = (await session.page.textContent('.agui-run-selector__trigger'))?.trim() ?? '';
    if (!scope.includes('r_gamma')) {
      fail(
        `clicking a Runs row left the scope reading ${JSON.stringify(scope)}. R2 is "scopes to ` +
          'that run AND switches to Timeline"; without the scope the other three runs are still ' +
          'on screen.',
      );
    }
    const listed = await seqsOf(session.page, '.agui-event-row');
    if (listed.join(',') !== '11,12,13') {
      fail(
        `the Timeline the click landed on lists seqs [${listed.join(', ')}], expected r_gamma's ` +
          'three records and nothing else.',
      );
    }
    await session.page.screenshot({ path: join(outDir, 'runs-located.png'), fullPage: true });

    // Back on Runs, the row that is now the scope says so.
    await openRuns(session.page);
    const scoped = (await runTable(session.page)).filter((row) => row.current);
    if (scoped.map((row) => row.runId).join(',') !== 'r_gamma') {
      fail(
        `after scoping to r_gamma the Runs table marks [${scoped.map((row) => row.runId).join(', ')}] ` +
          'as current. This table is the scope picker, so it has to show which run is in force.',
      );
    }
    if ((await runTable(session.page)).length !== 4) {
      fail(
        'the Runs table filtered itself to the scoped run. The tab whose job is choosing a run ' +
          'must keep showing the choices.',
      );
    }
    await session.page.screenshot({ path: join(outDir, 'runs-scoped.png'), fullPage: true });

    if (session.errors.length > 0) {
      fail(`Runs on an imported capture logged errors: ${session.errors.join(' | ')}`);
    }
    await session.close();
  }

  /* --- a redacted capture, produced by the real export and re-imported ---- */
  {
    const producer = await openPanel(browser, origin, { scheme: 'light' });
    await importFixture(producer.page, join(fixtureDir, 'runs-edge.agui.jsonl'));
    await producer.page.click('button[role="tab"][id="agui-tab-session"]');
    await producer.page.waitForSelector('.agui-export');
    await producer.page.click('.agui-export__groups button:has-text("Redact everything")');
    const saved = await clickAndSave(
      producer.page,
      'button:has-text("Download capture")',
      'Runs (redacted)',
    );
    await producer.close();
    if (saved === null) return;

    const redactedPath = join(outDir, 'runs-redacted.agui.jsonl');
    writeFileSync(redactedPath, saved.text, 'utf8');

    const session = await openPanel(browser, origin, { scheme: 'light' });
    await importFixture(session.page, redactedPath);
    await openRuns(session.page);
    await session.page.screenshot({ path: join(outDir, 'runs-redacted.png'), fullPage: true });

    const rows = await runTable(session.page);
    /*
     * Count first, and count for real.
     *
     * Every assertion below this line is over `rows`, and `[].every(...)` is `true` — so a
     * selector that stopped matching would let the whole redaction phase pass having examined
     * nothing at all. That is the exact way a gate stops being a gate.
     */
    if (rows.length !== 4) {
      fail(
        `the redacted capture drew ${String(rows.length)} Runs rows, expected 4. Nothing below ` +
          'this line asserts anything about a table that is not there.',
      );
      await session.close();
      return;
    }
    if (!rows.every((row) => row.redacted)) {
      fail(
        `only [${rows.filter((row) => row.redacted).map((row) => row.runId).join(', ')}] of the ` +
          'redacted capture’s rows are marked redacted. Every value in this file is a placeholder.',
      );
    }
    const flag = await session.page
      .$eval('.agui-runs__redacted-flag', (el) => getComputedStyle(el).backgroundColor)
      .catch(() => 'MISSING');
    if (flag === 'MISSING' || flag === 'rgba(0, 0, 0, 0)') {
      fail(
        `the per-row redaction mark has background ${flag} — a redacted run is drawn exactly ` +
          'like a live one, on the surface a colleague opening a bug report reads first.',
      );
    }
    const note = (await session.page.textContent('[data-testid="runs-redacted"]'))?.trim() ?? '';
    if (!/redacted/i.test(note)) {
      fail('a redacted capture does not say so on the Runs tab.');
    }

    /*
     * REDACTION REMOVES EVIDENCE; IT MUST NOT ADD FINDINGS.
     *
     * Reported as the real counts on both sides rather than as a bare pass, because a selector
     * that stopped matching would otherwise let this assert nothing at all.
     */
    for (const row of rows) {
      const before = originalIssueCounts[row.runId];
      const after = cellOf(row, 'issues')?.text ?? 'MISSING';
      if (before === undefined || after === 'MISSING') {
        fail(`could not compare issue counts for ${row.runId} (before=${String(before)}, after=${after}).`);
      } else if (Number(after) > Number(before)) {
        fail(
          `${row.runId} reports ${after} issues after redaction and ${before} before it. ` +
            'Redaction destroys evidence; a finding it invented is a finding about the exporter ' +
            'presented as one about the user’s agent.',
        );
      }
    }
    // §11 keeps ids, structure, ordering and timing, so every measurement in this table survives.
    const alpha = rowOf(rows, 'r_alpha');
    for (const [column, want] of [
      ['duration', '200ms'],
      ['ttft', '140ms'],
      ['agent', 'weather-agent'],
      ['events', '5'],
    ] as [string, string][]) {
      const got = cellOf(alpha, column)?.text ?? 'MISSING';
      if (got !== want) {
        fail(
          `r_alpha's ${column} reads ${JSON.stringify(got)} after redaction, expected ` +
            `${JSON.stringify(want)}. §11 replaces values, not timing, ids or structure — and ` +
            'this table shows none of the things redaction removes.',
        );
      }
    }

    if (session.errors.length > 0) {
      fail(`Runs on a redacted capture logged errors: ${session.errors.join(' | ')}`);
    }
    await session.close();
  }
}

/* -------------------------------------------------------------------------- */
/* Phase 2d′ — a narrow panel                                                  */
/* -------------------------------------------------------------------------- */

/** DevTools docked to the side of a laptop window. */
const NARROW_WIDTH = 760;

/**
 * Nothing the reader needs runs off the right edge of a narrow panel, and the tabs do not move.
 *
 * Every other phase opens the panel at 1100px, where the run picker's popup and the last Runs column
 * have room to spare. Both have run past the edge at this width.
 */
async function checkNarrow(browser: Browser, origin: string): Promise<void> {
  const session = await openPanel(browser, origin, {
    scheme: 'light',
    viewport: { width: NARROW_WIDTH, height: 520 },
  });
  try {
    const { page } = session;
    await importFixture(page, join(fixtureDir, 'runs-edge.agui.jsonl'));

    await page.click('.agui-run-selector__trigger');
    await page.waitForSelector('.agui-run-option');
    await expectInside(page, '.agui-run-selector__popup', 1, 'the open run picker');
    await page.screenshot({ path: join(outDir, 'narrow-run-picker.png') });
    await page.keyboard.press('Escape');

    await openRuns(page);
    // The heading and one cell for each of the four runs.
    await expectInside(page, ".agui-runs [data-column='issues']", 5, 'the Runs table’s Issues column');
    await page.screenshot({ path: join(outDir, 'narrow-runs.png') });

    const tabs = page.locator('.agui-tabs__tab');
    const widths = () => tabs.evaluateAll((els) => els.map((el) => el.getBoundingClientRect().width));
    const before = await widths();
    for (let i = 0; i < before.length; i++) {
      await tabs.nth(i).click();
      const after = await widths();
      if (after.join() !== before.join()) {
        fail(`selecting tab ${String(i + 1)} changed the tab widths from [${before.join(', ')}] to [${after.join(', ')}].`);
      }
    }

    if (session.errors.length > 0) fail(`the narrow panel logged errors: ${session.errors.join(' | ')}`);
  } finally {
    await session.close();
  }
}

/** Enough that the run picker has to scroll: it shows eight options. */
const MANY_RUNS = 20;

/**
 * Arrow keys in the run picker keep the active option on screen.
 *
 * DOM focus never leaves the search box, so an active option out of view leaves nothing to see at all.
 * The list decides where to scroll by counting rows of a stated height. When the options were drawn
 * shorter than that, a long list scrolled to the wrong place on the way back up.
 */
async function checkRunPicker(browser: Browser, origin: string): Promise<void> {
  const capture = join(outDir, 'many-runs.agui.jsonl');
  const lines: unknown[] = [
    {
      kind: 'header',
      schemaVersion: 1,
      tool: 'ag-ui-devtools@0.3.0',
      capturedAt: '2026-08-15T11:00:00.000Z',
      url: 'http://localhost:3000/',
      framework: 'react',
      transport: 'sse',
      redacted: [],
    },
  ];
  for (let run = 1; run <= MANY_RUNS; run++) {
    const connId = `c_${String(run)}`;
    const ids = { threadId: `t_${String(run)}`, runId: `r_${String(run)}` };
    const input = { ...ids, state: {}, messages: [], tools: [], context: [], forwardedProps: {} };
    lines.push(
      { kind: 'request', connId, tMs: run * 20, method: 'POST', url: '/agent', input },
      { kind: 'event', connId, seq: run * 2 - 1, tMs: run * 20, event: { type: 'RUN_STARTED', ...ids } },
      { kind: 'event', connId, seq: run * 2, tMs: run * 20 + 10, event: { type: 'RUN_FINISHED', ...ids } },
    );
  }
  writeFileSync(capture, `${lines.map((line) => JSON.stringify(line)).join('\n')}\n`, 'utf8');

  const session = await openPanel(browser, origin, { scheme: 'light' });
  try {
    const { page } = session;
    await importFixture(page, capture);
    if (await page.isVisible('.agui-app__load-error')) fail('the capture generated for the run picker does not decode.');
    await page.click('.agui-run-selector__trigger');
    // Focus moves to the search box just after the popup appears, and the first key must not beat it there.
    await page.waitForSelector('.agui-run-selector__search:focus');

    const names = ['All runs', ...Array.from({ length: MANY_RUNS }, (_, i) => `r_${String(i + 1)}`)];
    const down = names.map((_, i) => i).slice(1);
    const steps = [
      ...down.map((index) => ({ key: 'ArrowDown', index })),
      ...down.map((index) => ({ key: 'ArrowUp', index: index - 1 })).reverse(),
    ];
    for (const { key, index } of steps) {
      await page.keyboard.press(key);
      const name = names[index]!;
      try {
        await page.waitForFunction(
          (expected) =>
            document.querySelector('.agui-run-option[data-active="true"]')?.firstElementChild?.textContent === expected,
          name,
          { timeout: 5000 },
        );
      } catch {
        fail(`${key} in the run picker did not make ${name} the active option.`);
        break;
      }
      const outside = await page.$eval('.agui-run-selector .agui-vlist', (list) => {
        const view = list.getBoundingClientRect();
        const option = list.querySelector('.agui-run-option[data-active="true"]')!.getBoundingClientRect();
        return Math.round(Math.max(view.top - option.top, option.bottom - view.bottom));
      });
      if (outside > 0) {
        fail(
          `${key} moved the run picker to ${name}, which is ${String(outside)}px outside the visible list. ` +
            'Enter would choose a run the reader cannot see.',
        );
        break;
      }
      if (index === names.length - 1) await page.screenshot({ path: join(outDir, 'run-picker-end.png') });
    }

    const rings = await brokenFocusRings(page);
    if (rings.length > 0) fail(`focus is not fully visible with the run picker open: ${rings.join('; ')}`);
    if (session.errors.length > 0) fail(`the run picker logged errors: ${session.errors.join(' | ')}`);
  } finally {
    await session.close();
  }
}

/**
 * The UI tab's two columns use the height there is, side by side and stacked.
 *
 * Side by side, the list runs to the panel's bottom edge: space kept below it is a blank strip that cuts
 * the rows off early. Stacked, in a panel narrower than the one above, the details sit in a row sized to
 * their own content, and a height cap meant for the other layout cuts off the last line.
 */
async function checkUiLayout(browser: Browser, origin: string): Promise<void> {
  const session = await openPanel(browser, origin, {
    scheme: 'light',
    viewport: { width: 1100, height: 760 },
    shim: 'devtools-live-genui',
  });
  try {
    const { page } = session;
    await page.waitForSelector('.agui-event-row');
    await page.click('#agui-tab-ui');
    await page.locator('.agui-ui__node[data-component]').nth(2).click();

    const wide = await page.$eval('.agui-ui', (ui) => {
      const main = ui.querySelector('.agui-ui__main')!.getBoundingClientRect();
      return {
        beside: ui.querySelector('.agui-ui__details')!.getBoundingClientRect().left >= main.right,
        short: ui.closest('.agui-app__tabpanel')!.getBoundingClientRect().bottom - main.bottom,
      };
    });
    if (!wide.beside) fail('the UI tab is stacked at 1100px, so its side-by-side layout went unchecked.');
    if (Math.abs(wide.short) > LAYOUT_TOLERANCE_PX) {
      fail(`the UI tab’s list ends ${String(wide.short)}px above the bottom of the panel, not at it.`);
    }

    await page.setViewportSize({ width: 700, height: 760 });
    const measured = await page.$eval('.agui-ui', (ui) => {
      const main = ui.querySelector('.agui-ui__main')!.getBoundingClientRect();
      const details = ui.querySelector('.agui-ui__details')!;
      const box = details.getBoundingClientRect();
      return {
        stacked: box.top >= main.bottom,
        hidden: details.scrollHeight - details.clientHeight,
        gap: ui.getBoundingClientRect().bottom - box.bottom,
      };
    });
    if (!measured.stacked) fail('the UI tab is not stacked at 700px, so its stacked layout went unchecked.');
    if (measured.hidden > 0) {
      fail(`the stacked UI tab hides ${String(measured.hidden)}px of the selected component, with room to show it.`);
    }
    if (Math.abs(measured.gap - 16) > LAYOUT_TOLERANCE_PX) fail(`the stacked UI tab leaves ${String(measured.gap)}px under the details, not 16px.`);
    await page.screenshot({ path: join(outDir, 'narrow-ui.png') });
    if (session.errors.length > 0) fail(`the stacked UI tab logged errors: ${session.errors.join(' | ')}`);
  } finally {
    await session.close();
  }
}

/** Layout positions are fractions of a pixel, so equal lengths can differ in the last digits. */
const LAYOUT_TOLERANCE_PX = 0.5;

/** Every match is laid out between the viewport's left and right edges, and there are `count` of them. */
async function expectInside(page: Page, selector: string, count: number, what: string): Promise<void> {
  const boxes = await page.$$eval(selector, (els) =>
    els.map((el) => {
      const { left, right } = el.getBoundingClientRect();
      return { left, right, viewport: document.documentElement.clientWidth };
    }),
  );
  if (boxes.length !== count) {
    fail(`${what}: found ${String(boxes.length)} of ${selector}, expected ${String(count)}.`);
  }
  const outside = boxes.find(({ left, right, viewport }) => left < 0 || right > viewport);
  if (outside !== undefined) {
    fail(
      `${what} spans x=${String(Math.round(outside.left))} to ${String(Math.round(outside.right))} in a ` +
        `${String(outside.viewport)}px panel, so part of it is out of sight.`,
    );
  }
}

/* -------------------------------------------------------------------------- */
/* Phase 2f — Signals (§14.3, design G6, G7)                                   */
/* -------------------------------------------------------------------------- */

/** G7, verbatim — the gate holds the wording a person reads, not just the unit test's constant. */
const SIGNALS_EMPTY =
  'No Threadplane devtools events on this page. The Signals view needs a Threadplane app in development mode. If yours is, update Threadplane: some versions send no events. Also check that its createSession passes on the whole context (...context): picking fields from it leaves the events out.';

async function openSignals(page: Page): Promise<void> {
  await page.click('button[role="tab"][id="agui-tab-signals"]');
  await page.waitForSelector('.agui-signals');
}

/**
 * The Signals tab in its two states. Empty is the common one (most pages are not Threadplane apps),
 * so its wording is held to the same no-fault-words rule as Session's. Populated comes from the
 * `devtools-live-signals` shim: a live snapshot through the panel's own port code, with lit cells
 * that must PAINT (a filled cell is the whole of the view) and a column click that must land on
 * the matched Timeline row.
 */
async function checkSignals(browser: Browser, origin: string): Promise<void> {
  /* --- empty: G7's sentence, no fault words ------------------------------ */
  {
    const session = await openPanel(browser, origin, { scheme: 'light' });
    try {
      await openSignals(session.page);
      const text = ((await session.page.textContent('.agui-signals')) ?? '').replace(/\s+/g, ' ').trim();
      if (!text.includes(SIGNALS_EMPTY)) {
        fail(`the empty Signals tab does not say G7's sentence. It says: ${text}`);
      }
      const fault = FAULT_WORDS.exec(text);
      if (fault !== null) {
        fail(
          `the empty Signals tab words an ordinary absence as a fault: ${JSON.stringify(fault[0])} ` +
            `in ${JSON.stringify(text)}. Most pages are not Threadplane apps.`,
        );
      }
      await session.page.screenshot({ path: join(outDir, 'signals-empty.png'), fullPage: true });
    } finally {
      await session.close();
    }
  }

  /* --- populated: lit cells paint, a click selects a Timeline row --------- */
  {
    const session = await openPanel(browser, origin, { scheme: 'light', shim: 'devtools-live-signals' });
    try {
      // The snapshot lands on the Timeline first; Signals is one click away like every tab.
      await session.page.waitForSelector('.agui-event-row', { timeout: 5000 });
      await openSignals(session.page);
      await session.page.waitForSelector('.agui-signals__matrix', { timeout: 5000 });

      const blocks = await session.page.$$eval('.agui-signals__block', (els) =>
        els.map((el) => el.getAttribute('data-agent') ?? ''),
      );
      if (blocks.join(',') !== `${SIGNALS_SEED.agUiAgent},${SIGNALS_SEED.langGraphAgent}`) {
        fail(`Signals drew blocks ${JSON.stringify(blocks)} — expected the AG-UI agent then the LangGraph one.`);
      }

      const lit = await session.page.$$eval('.agui-signals__cell[data-lit="true"]', (els) =>
        els.map((el) => {
          const style = getComputedStyle(el);
          return { bg: style.backgroundColor, w: el.getBoundingClientRect().width };
        }),
      );
      if (lit.length !== SIGNALS_SEED.litCells) {
        fail(`Signals lit ${String(lit.length)} cells; the seeded reports wrote ${String(SIGNALS_SEED.litCells)} names.`);
      }
      const dark = await session.page.$eval('.agui-signals__cell[data-lit="false"]', (el) =>
        getComputedStyle(el).backgroundColor,
      );
      const unpainted = lit.filter((cell) => cell.w < 8 || cell.bg === dark || cell.bg === 'rgba(0, 0, 0, 0)');
      if (unpainted.length > 0) {
        fail(
          `${String(unpainted.length)} lit Signals cell(s) are not painted apart from an unlit one ` +
            `(${JSON.stringify(unpainted[0])} vs ${dark}). A lit cell that does not show is the whole view missing.`,
        );
      }

      // Column headers must tell neighbouring events apart. They used to clip at ~9 characters, so
      // TEXT_MESSAGE_START, _CONTENT and _END all painted as the same "TEXT_MESSAG…". Every header
      // here is ≤ 20 characters, so each must paint its whole name, unclipped.
      const headers = await session.page.$$eval(
        `.agui-signals__block[data-agent="${SIGNALS_SEED.agUiAgent}"] .agui-signals__col`,
        (els) =>
          els.map((el) => ({
            name: el.getAttribute('aria-label') ?? '',
            text: (el.textContent ?? '').trim(),
            clipped: el.scrollHeight > el.clientHeight + 1,
          })),
      );
      const bad = headers.filter((header) => header.text !== header.name || header.clipped);
      if (bad.length > 0) {
        fail(`Signals column headers do not paint their full event names: ${JSON.stringify(bad)}`);
      }
      const painted = new Set(headers.map((header) => header.text));
      for (const name of ['TEXT_MESSAGE_START', 'TEXT_MESSAGE_CONTENT']) {
        if (!painted.has(name)) fail(`no Signals column header reads ${name}; headers: ${JSON.stringify([...painted])}`);
      }

      await session.page.screenshot({ path: join(outDir, 'signals.png'), fullPage: true });

      await session.page.click(
        `.agui-signals__block[data-agent="${SIGNALS_SEED.agUiAgent}"] .agui-signals__col[data-seq="${String(SIGNALS_SEED.clickReportSeq)}"]`,
      );
      await session.page.waitForSelector('.agui-event-row[aria-selected="true"]', { timeout: 5000 });
      const tab = await session.page.getAttribute('button[role="tab"][aria-selected="true"]', 'id');
      if (tab !== 'agui-tab-timeline') {
        fail(`a Signals column click left the panel on ${String(tab)}, not Timeline.`);
      }
      const selected = await seqsOf(session.page, '.agui-event-row[aria-selected="true"]');
      if (selected.join(',') !== String(SIGNALS_SEED.expectedRecordSeq)) {
        fail(
          `a click on the third TEXT_MESSAGE_CONTENT report selected Timeline row(s) ${JSON.stringify(selected)}; ` +
            `the third TEXT_MESSAGE_CONTENT frame is seq ${String(SIGNALS_SEED.expectedRecordSeq)}.`,
        );
      }
      await session.page.screenshot({ path: join(outDir, 'signals-selected.png'), fullPage: true });

      // A pseudo-event has no frame: the tab stays put and says so quietly.
      await openSignals(session.page);
      await session.page.click(
        `.agui-signals__block[data-agent="${SIGNALS_SEED.langGraphAgent}"] .agui-signals__col[data-seq="1"]`,
      );
      const status = ((await session.page.textContent('.agui-signals__status')) ?? '').trim();
      if (!/no matching frame/i.test(status) || FAULT_WORDS.test(status)) {
        fail(`a Signals click with no frame to select said ${JSON.stringify(status)}.`);
      }

      if (session.errors.length > 0) {
        fail(`the panel logged errors on the Signals tab: ${session.errors.join(' | ')}`);
      }
    } finally {
      await session.close();
    }
  }
}

/* -------------------------------------------------------------------------- */
/* Phase 2f′ — UI (§14.5, U6)                                                   */
/* -------------------------------------------------------------------------- */

/** U6's empty state, verbatim (`UI_EMPTY_TEXT`). */
const UI_EMPTY =
  'No generative UI in this capture yet — the UI view lists A2UI and json-render surfaces from Threadplane and from CopilotKit’s A2UI middleware as they arrive.';

async function openUi(page: Page): Promise<void> {
  await page.click('button[role="tab"][id="agui-tab-ui"]');
  await page.waitForSelector('.agui-ui');
}

interface UiBadge {
  id: string;
  state: string;
  label: string;
  from: string;
  color: string;
}

/** Every node of one surface (first occurrence per id), with its painted badge. */
function uiBadges(page: Page, surface: string, run: string): Promise<UiBadge[]> {
  return page.$$eval(`.agui-ui__surface[data-surface="${surface}"][data-run="${run}"] .agui-ui__node[data-state]`, (els) => {
    const seen = new Set<string>();
    const out: { id: string; state: string; label: string; from: string; color: string }[] = [];
    for (const el of els) {
      const id = el.getAttribute('data-component') ?? '';
      if (seen.has(id)) continue;
      seen.add(id);
      const badge = el.querySelector('.agui-ui__badge');
      out.push({
        id,
        state: el.getAttribute('data-state') ?? '',
        label: (badge?.textContent ?? '').trim(),
        from: el.getAttribute('data-from') ?? '',
        color: badge === null ? '' : getComputedStyle(badge).color,
      });
    }
    return out;
  });
}

function uiFindings(page: Page, surface: string, run: string): Promise<string[]> {
  return page.$$eval(`.agui-ui__surface[data-surface="${surface}"][data-run="${run}"] .agui-ui__finding`, (els) =>
    els.map((el) => {
      const message = el.querySelector('.agui-ui__message')?.textContent ?? '';
      return `${el.getAttribute('data-code') ?? ''} ${el.getAttribute('data-basis') ?? ''} ${message}`;
    }),
  );
}

function stateMap(badges: UiBadge[]): Record<string, string> {
  return Object.fromEntries(badges.map((badge) => [badge.id, badge.label]));
}

/**
 * The UI tab: empty, then both golden fixtures imported through the real file input (node states
 * from the wire checks), then the Threadplane one LIVE with a render report for its cockpit
 * surface (`devtools-live-genui`) — where the node states must switch to the hook's and the
 * checks must become exact against the reported registry.
 */
async function checkUi(browser: Browser, origin: string): Promise<void> {
  /* --- empty: U6's sentence, no fault words -------------------------------- */
  {
    const session = await openPanel(browser, origin, { scheme: 'light' });
    try {
      await openUi(session.page);
      const text = ((await session.page.textContent('.agui-ui')) ?? '').replace(/\s+/g, ' ').trim();
      if (!text.includes(UI_EMPTY)) fail(`the empty UI tab does not say U6's sentence. It says: ${text}`);
      const fault = FAULT_WORDS.exec(text);
      if (fault !== null) fail(`the empty UI tab words an ordinary absence as a fault: ${JSON.stringify(fault[0])}`);
      await session.page.screenshot({ path: join(outDir, 'ui-empty.png'), fullPage: true });
    } finally {
      await session.close();
    }
  }

  /* --- CopilotKit: exact catalog, unknown type, its subtree, findings ------ */
  {
    const session = await openPanel(browser, origin, { scheme: 'light' });
    try {
      const page = session.page;
      await importFixture(page, join(fixtureDir, 'genui-copilotkit.agui.jsonl'));
      await openUi(page);
      const runs = await page.$$eval('.agui-ui__run', (els) => els.map((el) => el.getAttribute('data-run') ?? ''));
      if (runs.join(',') !== 'r-v10,r-v02') fail(`UI grouped CopilotKit surfaces under runs ${JSON.stringify(runs)}`);
      const surfaces = await page.$$eval('.agui-ui__surface', (els) => els.map((el) => el.getAttribute('data-surface') ?? ''));
      const expectedSurfaces = ['hotels', 'notice', 'a2ui-surface-outer1', 'test-surface', 'login-form', 'card-1'];
      if (surfaces.join(',') !== expectedSurfaces.join(',')) fail(`UI drew CopilotKit surfaces ${JSON.stringify(surfaces)}`);
      const hotels = stateMap(await uiBadges(page, 'hotels', 'r-v10'));
      const expectedHotels = {
        root: 'rendered', title: 'rendered', list: 'rendered', card: 'rendered', badge: 'unknown type', badgeText: 'not rendered',
      };
      if (JSON.stringify(hotels) !== JSON.stringify(expectedHotels)) fail(`UI badged hotels ${JSON.stringify(hotels)}`);
      const basis = await page.textContent('.agui-ui__surface[data-surface="hotels"] .agui-ui__meta .agui-ui__basis');
      if (basis?.trim() !== 'exact') fail(`hotels' catalog basis reads ${JSON.stringify(basis)}, not exact`);
      const findings = await uiFindings(page, 'hotels', 'r-v10');
      const codes = findings.map((finding) => finding.split(' ').slice(0, 2).join(' '));
      if (codes.join(',') !== 'unknown_component exact,missing_required_prop exact,orphaned_subtree exact') {
        fail(`UI listed hotels' findings as ${JSON.stringify(findings)}`);
      }
      // A finding's colour must differ from a rendered badge's: the unknown type is the story here.
      const painted = await uiBadges(page, 'hotels', 'r-v10');
      const unknownColor = painted.find((badge) => badge.id === 'badge')?.color;
      const renderedColor = painted.find((badge) => badge.id === 'root')?.color;
      if (unknownColor === undefined || unknownColor === renderedColor) {
        fail(`the unknown-type badge paints like a rendered one (${String(unknownColor)} vs ${String(renderedColor)})`);
      }

      await page.click('.agui-ui__surface[data-surface="hotels"] .agui-ui__node[data-component="card"]');
      const details = ((await page.textContent('.agui-ui__details')) ?? '').replace(/\s+/g, ' ');
      if (!details.includes('HotelCard') || !details.includes('Show frame 5 in Timeline')) {
        fail(`selecting hotels/card showed ${JSON.stringify(details.slice(0, 200))}`);
      }
      await page.screenshot({ path: join(outDir, 'ui-copilotkit.png'), fullPage: true });
      await page.click('.agui-ui__details .agui-ui__frame');
      await page.waitForSelector('.agui-event-row[aria-selected="true"]', { timeout: 5000 });
      const selected = await seqsOf(page, '.agui-event-row[aria-selected="true"]');
      if (selected.join(',') !== '5') fail(`the UI tab's source-frame link selected Timeline row(s) ${JSON.stringify(selected)}, not 5`);
      if (session.errors.length > 0) fail(`the panel logged errors on the UI tab: ${session.errors.join(' | ')}`);
    } finally {
      await session.close();
    }
  }

  /* --- Threadplane, imported: states from the checks ------------------------- */
  let importedCockpit: Record<string, string> = {};
  {
    const session = await openPanel(browser, origin, { scheme: 'light' });
    try {
      const page = session.page;
      await importFixture(page, join(fixtureDir, 'genui-threadplane-agui.agui.jsonl'));
      await openUi(page);
      const badges = await uiBadges(page, 'spec:root', 'r-tp2');
      importedCockpit = stateMap(badges);
      if (badges.length !== 10 || badges.some((badge) => badge.label !== 'rendered' || badge.from !== 'checks')) {
        fail(`imported, the cockpit surface should be 10 nodes inferred rendered; it is ${JSON.stringify(badges)}`);
      }
      const note = await page.textContent('.agui-ui__surface[data-surface="spec:root"][data-run="r-tp2"] .agui-ui__states');
      if (note?.trim() !== 'Node states inferred from the wire checks.') fail(`imported cockpit states note: ${JSON.stringify(note)}`);
      const runFindings = await page.$$eval('.agui-ui__run[data-run="r-tp1"] > .agui-ui__findings .agui-ui__finding', (els) =>
        els.map((el) => el.getAttribute('data-code') ?? ''),
      );
      if (runFindings.join(',') !== 'unparsed_envelope,unterminated_envelope,truncated_payload,partial_args_invalid') {
        fail(`r-tp1's extraction findings read ${JSON.stringify(runFindings)}`);
      }
      const sText = await uiFindings(page, 's-text', 'r-tp1');
      if (!sText.some((finding) => finding.startsWith('catalog_mismatch inferred'))) {
        fail(`s-text should carry an inferred catalog_mismatch; it has ${JSON.stringify(sText)}`);
      }
      await page.screenshot({ path: join(outDir, 'ui-threadplane.png'), fullPage: true });
    } finally {
      await session.close();
    }
  }

  /* --- Threadplane, live with a render report: states from the hook ---------- */
  for (const scheme of ['light', 'dark'] as const) {
    const session = await openPanel(browser, origin, { scheme, shim: 'devtools-live-genui' });
    try {
      const page = session.page;
      await page.waitForSelector('.agui-event-row', { timeout: 5000 });
      await openUi(page);
      await page.waitForSelector('.agui-ui__surface[data-surface="spec:root"][data-run="r-tp2"]', { timeout: 5000 });
      const badges = await uiBadges(page, 'spec:root', 'r-tp2');
      const live = stateMap(badges);
      const expected: Record<string, string> = {
        root: 'rendered',
        stats_row: 'rendered',
        on_time_card: 'rendered',
        flights_card: 'rendered',
        delay_card: 'fallback',
        load_card: 'rendered',
        charts_row: 'rendered',
        trend_chart: 'unknown type',
        airline_chart: 'unknown type',
        table_section: 'not rendered',
      };
      if (JSON.stringify(live) !== JSON.stringify(expected)) {
        fail(`with the render report, the cockpit nodes read ${JSON.stringify(live)}; expected ${JSON.stringify(expected)}`);
      }
      if (badges.some((badge) => badge.from !== 'app')) fail(`some cockpit nodes did not take the hook's state: ${JSON.stringify(badges)}`);
      if (JSON.stringify(live) === JSON.stringify(importedCockpit)) fail('the render report changed no node state');
      const note = await page.textContent('.agui-ui__surface[data-surface="spec:root"][data-run="r-tp2"] .agui-ui__states');
      if (note?.trim() !== `Node states reported by the app (render report ${String(GENUI_RENDER_REPORT.seq)}).`) {
        fail(`live cockpit states note: ${JSON.stringify(note)}`);
      }
      const findings = await uiFindings(page, 'spec:root', 'r-tp2');
      const unknown = findings.filter((finding) => finding.startsWith('unknown_component exact'));
      if (unknown.length !== 2 || !unknown[0]?.includes('line_chart') || !unknown[1]?.includes('bar_chart')) {
        fail(`with the reported registry, the cockpit's exact unknown types read ${JSON.stringify(findings)}`);
      }
      // The earlier run's surface of the same id keeps the checks' states.
      const earlier = await page.textContent('.agui-ui__surface[data-surface="spec:root"][data-run="r-tp1"] .agui-ui__states');
      if (earlier?.trim() !== 'Node states inferred from the wire checks.') fail(`r-tp1's spec:root took the report: ${JSON.stringify(earlier)}`);

      await page.click('.agui-ui__surface[data-surface="spec:root"][data-run="r-tp2"] .agui-ui__node[data-component="trend_chart"]');
      await page.waitForSelector('.agui-ui__details[data-component="trend_chart"]');
      await page.locator('.agui-ui__surface[data-surface="spec:root"][data-run="r-tp2"]').scrollIntoViewIfNeeded();
      await page.screenshot({ path: join(outDir, `ui-threadplane-reported-${scheme}.png`), fullPage: true });
      if (session.errors.length > 0) fail(`the panel logged errors on the live UI tab: ${session.errors.join(' | ')}`);
    } finally {
      await session.close();
    }
  }
}

/* -------------------------------------------------------------------------- */
/* Phase 2g — Simulate (§14.4, design R6, R7, R9)                              */
/* -------------------------------------------------------------------------- */

const DEVMODE_OFF_REASON = `Developer mode is off for ${SIGNALS_INSPECTED_ORIGIN}. Turn it on above to arm.`;
const DEVMODE_BANNER = 'Developer mode: this page’s next agent run can be scripted from the panel.';

/**
 * The Simulate tab, off and on, through the `devtools-live-simulate` shim: the panel's own port
 * code talking to a stand-in worker whose fake hook acks like Threadplane's.
 *
 * Off: Arm is disabled and says why, naming the origin; no banner. On: the banner is on screen,
 * Arm sends exactly one arm for LangGraph (inferred from the Signals reports), and the arm list
 * goes armed → consumed — the hook's acks, shown 1-based.
 */
async function checkSimulate(browser: Browser, origin: string): Promise<void> {
  const session = await openPanel(browser, origin, { scheme: 'light', shim: 'devtools-live-simulate' });
  try {
    const page = session.page;
    await page.waitForSelector('.agui-event-row', { timeout: 5000 });
    await page.click('button[role="tab"][id="agui-tab-simulate"]');
    await page.waitForSelector('.agui-simulate');

    /* --- off: disabled, with the reason ------------------------------------ */
    const arm = page.locator('.agui-simulate__arm-button');
    if (!(await arm.isDisabled())) fail('the Simulate tab’s Arm button is enabled while Developer mode is off.');
    const reason = ((await page.textContent('.agui-simulate__reason')) ?? '').trim();
    if (reason !== DEVMODE_OFF_REASON) {
      fail(`with Developer mode off the Simulate tab says ${JSON.stringify(reason)}, expected ${JSON.stringify(DEVMODE_OFF_REASON)}.`);
    }
    if ((await page.locator('.agui-devmode__banner').count()) !== 0) {
      fail('the Developer-mode banner is on screen while Developer mode is off.');
    }
    const shown = await page.$eval('.agui-simulate', (el) => (el as HTMLElement).innerText);
    if (!/top frame only/.test(shown)) fail('the Simulate tab does not say only the top frame’s agent is reached (R7).');
    const adapter = await page.$eval('select[aria-label="Adapter"]', (el) => (el as HTMLSelectElement).value);
    if (adapter !== 'langgraph') {
      fail(`the Simulate tab inferred adapter ${JSON.stringify(adapter)}; the latest Signals report is LangGraph's.`);
    }
    await page.screenshot({ path: join(outDir, 'simulate-off.png'), fullPage: true });

    /* --- on: the banner, an arm, and its acks ------------------------------ */
    await page.click('.agui-simulate input[role="switch"]');
    await page.waitForSelector('.agui-devmode__banner', { timeout: 5000 });
    const banner = ((await page.textContent('.agui-devmode__banner')) ?? '').trim();
    if (banner !== DEVMODE_BANNER) fail(`the Developer-mode banner reads ${JSON.stringify(banner)}.`);
    if (await arm.isDisabled()) {
      fail('the Simulate tab’s Arm button stayed disabled with Developer mode on and a valid template.');
      return;
    }
    const size = ((await page.textContent('.agui-simulate__size')) ?? '').trim();
    if (!/ of 2 MB$/.test(size)) fail(`the Simulate tab shows no size against the 2 MB limit (${JSON.stringify(size)}).`);

    await arm.click();
    try {
      await page.waitForSelector('.agui-simulate__arm[data-state="consumed"]', { timeout: 5000 });
    } catch {
      const rows = await page.$$eval('.agui-simulate__arm', (els) => els.map((el) => (el as HTMLElement).innerText));
      fail(`no arm reached "consumed" in the Simulate tab's arm list. Rows: ${JSON.stringify(rows)}`);
      return;
    }
    const row = await page.$eval('.agui-simulate__arm', (el) => (el as HTMLElement).innerText.replace(/\s+/g, ' ').trim());
    for (const wanted of ['Interrupt (approval)', 'consumed run 1 of 2', 'armed → consumed run 1 of 2']) {
      if (!row.includes(wanted)) fail(`the arm row does not show ${JSON.stringify(wanted)}. It reads: ${row}`);
    }
    const hook = await page.evaluate(() => (window as unknown as { __SIMULATE_HOOK__: { arms: Array<{ adapter: string; runs: unknown[] }> } }).__SIMULATE_HOOK__);
    if (hook.arms.length !== 1 || hook.arms[0]?.adapter !== 'langgraph' || hook.arms[0]?.runs.length !== 2) {
      fail(`the fake hook received ${JSON.stringify(hook.arms.map((a) => ({ adapter: a.adapter, runs: a.runs.length })))}; expected one LangGraph arm of 2 runs.`);
    }
    await page.screenshot({ path: join(outDir, 'simulate-armed.png'), fullPage: true });

    if (session.errors.length > 0) fail(`the panel logged errors on the Simulate tab: ${session.errors.join(' | ')}`);
  } finally {
    await session.close();
  }
}

/* -------------------------------------------------------------------------- */
/* Phase 3 — does a real click produce a real file? (design decision E1)       */
/* -------------------------------------------------------------------------- */

interface Saved {
  filename: string;
  text: string;
}

/**
 * Click something and wait for the file it saves.
 *
 * `waitForEvent('download')` is the only honest assertion available here: it fires when Chromium
 * actually begins writing a file, which is exactly the step no unit test can reach. A timeout is
 * therefore a real failure — E1's mechanism did not work in this document — and never a flake to
 * be retried away.
 */
async function clickAndSave(page: Page, selector: string, where: string): Promise<Saved | null> {
  try {
    const [download] = await Promise.all([
      page.waitForEvent('download', { timeout: 10_000 }),
      page.click(selector),
    ]);
    const path = await download.path();
    return { filename: download.suggestedFilename(), text: readFileSync(path, 'utf8') };
  } catch (error) {
    fail(
      `${where}: clicking ${selector} produced no download within 10s ` +
        `(${error instanceof Error ? error.message : String(error)}). Design decision E1 relies on ` +
        'Blob + URL.createObjectURL + a programmatic anchor needing no `downloads` permission. If ' +
        'that is blocked in this document, E1 is wrong and the alternative is the `downloads` ' +
        'permission — which requirements §11 does not allow to be added for convenience, so it is ' +
        'a decision to be taken deliberately, not a quiet manifest edit.',
    );
    return null;
  }
}

function headerLine(saved: Saved): Record<string, unknown> {
  const first = saved.text.split('\n')[0] ?? '';
  return JSON.parse(first) as Record<string, unknown>;
}

/**
 * Drive both export surfaces against a loaded capture, and read what came out.
 *
 * `where` names the document being driven, because this runs twice: once over `dist/` on http,
 * and once at the extension's own origin, and a failure in only one of the two is the single most
 * useful thing this gate can say.
 */
async function checkExportSurfaces(page: Page, where: string, shots: string): Promise<void> {
  /* --- the toolbar: one click, current scope, unredacted --------------- */
  const toolbar = await clickAndSave(page, 'button[title*="Download this capture"]', where);
  if (toolbar === null) return;

  if (!/^agui-localhost-3000-.+\.agui\.jsonl$/.test(toolbar.filename)) {
    fail(`${where}: the toolbar saved ${JSON.stringify(toolbar.filename)}, expected agui-<host>-<ISO>.agui.jsonl.`);
  }
  const lines = toolbar.text.split('\n').filter((line) => line !== '');
  if (lines.length !== 17) {
    fail(
      `${where}: the exported capture holds ${String(lines.length)} lines, expected 17 ` +
        '(header + request + 15 records). A file that downloads but is empty is worse than no file.',
    );
  }
  const header = headerLine(toolbar);
  if (header.kind !== 'header') {
    fail(`${where}: line 1 of the exported file is not a header (requirements §10).`);
  }
  if (JSON.stringify(header.redacted) !== '[]') {
    fail(
      `${where}: the toolbar export declared redacted=${JSON.stringify(header.redacted)}. E5 makes ` +
        'this surface unredacted, and the button says so.',
    );
  }
  // The button is labelled "unredacted". If the text is not in the file, the label is a lie.
  if (!toolbar.text.includes('The weather in Paris')) {
    fail(`${where}: the toolbar export is labelled unredacted but the message text is not in it.`);
  }

  /* --- the Session tab: full control, and a redacted bug report -------- */
  await page.click('button[role="tab"][id="agui-tab-session"]');
  await page.waitForSelector('.agui-export');
  await page.screenshot({ path: join(outDir, `${shots}-export-controls.png`), fullPage: true });

  const summary = (await page.textContent('[data-testid="agui-export-summary"]'))?.trim() ?? '';
  if (!summary.includes('unredacted')) {
    fail(
      `${where}: the export summary reads ${JSON.stringify(summary)}. E5 requires the panel to ` +
        'state what will be included, and redaction is never a silent default.',
    );
  }

  await page.click('.agui-export__groups button:has-text("Redact everything")');
  const redacted = await clickAndSave(page, 'button:has-text("Download capture")', `${where} (redacted)`);
  if (redacted === null) return;

  await page.screenshot({ path: join(outDir, `${shots}-export-redacted.png`), fullPage: true });

  const redactedHeader = headerLine(redacted);
  if (
    JSON.stringify(redactedHeader.redacted) !==
    JSON.stringify(['text', 'reasoning', 'toolArgs', 'toolResults', 'state'])
  ) {
    fail(
      `${where}: a fully redacted export declared redacted=${JSON.stringify(redactedHeader.redacted)}. ` +
        'The header is the only record of what was replaced (§11).',
    );
  }
  /*
   * Done-when #7, asserted on the bytes a user would actually hand to a colleague.
   *
   * Every entry here is a VALUE. Keys — `lastCity`, `counter`, `notes` — survive redaction by
   * design: §11 keeps structure, types, ordering and sizes, which is what makes the file a
   * protocol bug report rather than a blank one. Listing a key here would be asserting the
   * opposite of the requirement.
   */
  for (const secret of ['The weather in Paris', 'is sunny and 24', 'first note', 'Sunny', 'tempC']) {
    if (redacted.text.includes(secret)) {
      fail(`${where}: a fully redacted export still contains ${JSON.stringify(secret)}.`);
    }
  }
  if (!redacted.text.includes('«redacted:')) {
    fail(`${where}: a fully redacted export carries no placeholder — nothing was redacted at all.`);
  }
  if (!redacted.text.includes('RUN_FINISHED') || !redacted.text.includes('get_weather')) {
    fail(
      `${where}: a fully redacted export lost its structure. §11 keeps types, ids, ordering and ` +
        'sizes — that is what makes it a protocol bug report rather than a blank file.',
    );
  }

  /* --- the fixture export --------------------------------------------- */
  await page.click('.agui-export__groups button:has-text("Redact nothing")');
  const fixture = await clickAndSave(page, 'button:has-text("Download TypeScript fixture")', where);
  if (fixture === null) return;

  if (!fixture.filename.endsWith('.fixture.ts')) {
    fail(`${where}: the fixture export saved ${JSON.stringify(fixture.filename)}, expected *.fixture.ts.`);
  }
  if (!fixture.text.includes('export const events: AguiEvent[] = [')) {
    fail(`${where}: the fixture export holds no event array (E7).`);
  }

  /* --- the Threadplane test: off for an AG-UI-only capture (T6) ---------- */
  const threadplane = page.locator('button:has-text("Download Threadplane test")');
  if (!(await threadplane.isDisabled())) {
    fail(`${where}: the Threadplane test button is enabled for happy-run, which has no LangGraph connection.`);
  }
  const reason = (await page.textContent('[data-testid="agui-export-threadplane-reason"]'))?.trim() ?? '';
  if (!reason.includes('no LangGraph Platform connection')) {
    fail(`${where}: the disabled Threadplane test button states no reason (read ${JSON.stringify(reason)}).`);
  }
}

/**
 * T6 over a real LangGraph capture: the button is enabled, and a real click saves a spec that
 * replays the capture through `MockAgentTransport`.
 */
async function checkThreadplaneExport(browser: Browser, origin: string): Promise<void> {
  const session = await openPanel(browser, origin, { scheme: 'dark' });
  try {
    const { page } = session;
    await importFixture(page, join(fixtureDir, 'lg-reasoning.agui.jsonl'));
    await page.click('button[role="tab"][id="agui-tab-session"]');
    await page.waitForSelector('.agui-export');
    const button = page.locator('button:has-text("Download Threadplane test")');
    if (await button.isDisabled()) {
      fail('lg-reasoning: the Threadplane test button is disabled for a LangGraph capture.');
      return;
    }
    const spec = await clickAndSave(page, 'button:has-text("Download Threadplane test")', 'lg-reasoning');
    if (spec === null) return;
    await page.screenshot({ path: join(outDir, 'served-export-threadplane.png'), fullPage: true });
    if (!/^threadplane-127\.0\.0\.1-2024-.+\.spec\.ts$/.test(spec.filename)) {
      fail(`lg-reasoning: the Threadplane export saved ${JSON.stringify(spec.filename)}, expected threadplane-<host>-<ISO>.spec.ts.`);
    }
    for (const wanted of ['MockAgentTransport', 'frames_1']) {
      if (!spec.text.includes(wanted)) fail(`lg-reasoning: the saved Threadplane spec has no ${wanted}.`);
    }
    if (session.errors.length > 0) {
      fail(`the Threadplane export logged errors: ${session.errors.join(' | ')}`);
    }
  } finally {
    await session.close();
  }
}

/**
 * The served `dist/` on http — the same document the paint and data phases drove.
 *
 * Driven in the DARK scheme deliberately: the extension-origin pass below runs light, so between
 * the two every export control is drawn in both. A control styled in one scheme and bare in the
 * other is exactly what this gate exists to catch.
 */
async function checkExport(browser: Browser, origin: string): Promise<void> {
  const session = await openPanel(browser, origin, { scheme: 'dark' });
  try {
    await importFixture(session.page, join(fixtureDir, 'happy-run.agui.jsonl'));
    await checkExportSurfaces(session.page, 'served dist/', 'served');
    if (session.errors.length > 0) {
      fail(`exporting logged errors: ${session.errors.join(' | ')}`);
    }
  } finally {
    await session.close();
  }
  await checkThreadplaneExport(browser, origin);
}

/**
 * The same drive, at the extension's own origin, with the real unpacked extension loaded.
 *
 * This is as close to a DevTools panel document as anything automatable gets. A DevTools panel IS
 * `chrome-extension://<id>/…/panel.html`, loaded in an iframe inside the DevTools window — so the
 * origin, the extension CSP and the `chrome` API surface driven here are the real ones, and the
 * only thing not reproduced is the surrounding `devtools://` frame. That matters because the
 * plausible way E1 fails is a CSP or a policy attached to the extension origin, not to the frame.
 *
 * `channel: 'chromium'` is mandatory: a default headless launch resolves to
 * `chromium-headless-shell`, which is built WITHOUT the extensions stack — it accepts
 * `--load-extension`, registers no service worker, and reports no error, so this would pass
 * having loaded nothing at all.
 */
async function checkExportInExtension(): Promise<void> {
  if (!existsSync(join(distDir, 'manifest.json'))) {
    fail(`${join(distDir, 'manifest.json')} does not exist, so the extension could not be loaded.`);
    return;
  }

  let ctx: BrowserContext | null = null;
  try {
    ctx = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), 'agui-panel-')), {
      channel: 'chromium',
      headless: true,
      viewport: { width: 1100, height: 760 },
      args: [`--disable-extensions-except=${distDir}`, `--load-extension=${distDir}`],
    });
  } catch (error) {
    fail(
      'could not launch Chromium with the unpacked extension, so E1 could not be verified at the ' +
        `extension origin: ${error instanceof Error ? error.message : String(error)}. ` +
        'This needs the FULL `chromium` build (`playwright install chromium`), not the headless shell.',
    );
    return;
  }

  try {
    // `serviceWorkers()` is frequently empty immediately after launch — measured by the capture
    // e2e, and the reason it has the same fallback.
    const worker = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent('serviceworker', { timeout: 20_000 }));
    const extensionId = new URL(worker.url()).host;

    const page = await ctx.newPage();
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (message) => {
      if (message.type() === 'error') errors.push(message.text());
    });

    await page.goto(`chrome-extension://${extensionId}/src/panel/panel.html`);
    await page.waitForSelector('.agui-app');
    await loadPanelFonts(page);
    await checkFontsRender(page, 'the extension origin');
    await importFixture(page, join(fixtureDir, 'happy-run.agui.jsonl'));

    await checkExportSurfaces(page, 'the extension origin', 'extension');

    if (errors.length > 0) {
      fail(`the panel logged errors at the extension origin: ${errors.join(' | ')}`);
    }
  } catch (error) {
    fail(
      'driving the panel at the extension origin failed: ' +
        (error instanceof Error ? error.message : String(error)),
    );
  } finally {
    await ctx.close();
  }
}

/* -------------------------------------------------------------------------- */
/* Phase 2e — a LangGraph Platform capture reads as one (spec L14, L15, L11)   */
/* -------------------------------------------------------------------------- */

interface TimelineRowShot {
  seq: number;
  type: string;
  summary: string;
}

/**
 * Every Timeline row, by walking the virtual list a viewport at a time. Only ~30 rows are ever in
 * the DOM, so a single query would count the window, not the capture.
 */
async function allTimelineRows(page: Page): Promise<TimelineRowShot[]> {
  const bySeq = new Map<number, TimelineRowShot>();
  const total = await page.$eval('.agui-timeline .agui-vlist', (el) => el.scrollHeight);
  const step = await page.$eval('.agui-timeline .agui-vlist', (el) => Math.max(el.clientHeight - 44, 22));
  for (let top = 0; ; top += step) {
    await page.$eval('.agui-timeline .agui-vlist', (el, y) => {
      el.scrollTop = y;
      el.dispatchEvent(new Event('scroll'));
    }, top);
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => done(null))));
    const rows = await page.$$eval('.agui-event-row', (els) =>
      els.map((el) => ({
        seq: Number(el.getAttribute('data-seq') ?? '-1'),
        type: (el.querySelector('.agui-event-row__type')?.textContent ?? '').trim(),
        summary: (el.querySelector('.agui-event-row__summary')?.textContent ?? '').trim(),
      })),
    );
    for (const row of rows) bySeq.set(row.seq, row);
    if (top >= total) break;
  }
  await page.$eval('.agui-timeline .agui-vlist', (el) => {
    el.scrollTop = 0;
    el.dispatchEvent(new Event('scroll'));
  });
  return [...bySeq.values()].sort((a, b) => a.seq - b.seq);
}

/** Scroll the Timeline's virtual list to a seq's row (rows are in seq order from 1) and click it. */
async function clickTimelineSeq(page: Page, seq: number): Promise<void> {
  await page.$eval('.agui-timeline .agui-vlist', (el, y) => {
    el.scrollTop = y;
    el.dispatchEvent(new Event('scroll'));
  }, (seq - 1) * 22);
  await page.click(`.agui-event-row[data-seq="${String(seq)}"]`);
  await page.waitForSelector('.agui-detail__title');
}

/** The first `messages` frame of a capture that carries answer text — its Derived must hold CONTENT. */
function firstTextFrameSeq(fixture: string): number {
  for (const line of readFileSync(join(fixtureDir, fixture), 'utf8').split('\n')) {
    if (line.trim() === '') continue;
    const parsed = JSON.parse(line) as { kind: string; seq?: number; sseEvent?: string; event?: unknown };
    if (parsed.kind !== 'event' || parsed.sseEvent !== 'messages' || !Array.isArray(parsed.event)) continue;
    const content = (parsed.event[0] as { content?: unknown } | undefined)?.content;
    const hasText = Array.isArray(content)
      ? content.some((part) => (part as { type?: unknown; text?: unknown }).type === 'text' && (part as { text?: unknown }).text !== '')
      : typeof content === 'string' && content !== '';
    if (hasText && parsed.seq !== undefined) return parsed.seq;
  }
  return -1;
}

/**
 * The recorded LangGraph capture, through every tab, and a subgraph capture through Runs.
 *
 * The unit tests assert the model and the markup. What only this gate can say is that a real
 * 1,213-frame recording, imported through the panel's own file input, is drawn as a LangGraph
 * capture everywhere a reader looks: rows named by their wire event, a Derived section saying what
 * each frame was read as (L14), the answer and its collapsed reasoning in Messages, one finished
 * run, and a Session that names the protocol (L15).
 */
async function checkLangGraph(browser: Browser, origin: string): Promise<void> {
  /* --- lg-reasoning: Timeline, Messages, Runs, Session -------------------- */
  {
    const session = await openPanel(browser, origin, { scheme: 'dark' });
    const { page } = session;
    await importFixture(page, join(fixtureDir, 'lg-reasoning.agui.jsonl'));

    const rows = await allTimelineRows(page);
    if (rows.length !== 1213) {
      fail(`lg-reasoning rendered ${String(rows.length)} Timeline rows, expected 1213.`);
    }
    const types = new Set(rows.map((row) => row.type));
    for (const wanted of ['metadata', 'messages', 'values']) {
      if (!types.has(wanted)) fail(`no lg-reasoning Timeline row is labelled ${wanted}.`);
    }
    if (types.has('unparsed')) {
      fail('an lg-reasoning Timeline row is labelled "unparsed"; every frame names its wire event.');
    }
    // Every frame of the recording decoded — a `messages` tuple is a JSON array, not a failure.
    const unparsed = rows.filter((row) => row.summary.includes('unparsed'));
    if (unparsed.length > 0) {
      fail(
        `${String(unparsed.length)} lg-reasoning Timeline rows summarize as "unparsed" (first: seq ` +
          `${String(unparsed[0]?.seq)}, ${JSON.stringify(unparsed[0]?.summary)}); every frame decoded.`,
      );
    }
    const badge = (await page.textContent('.agui-issue-badge__count'))?.trim();
    if (badge !== '0 issues') {
      fail(`lg-reasoning issue badge reads ${JSON.stringify(badge)}, expected "0 issues".`);
    }

    const textSeq = firstTextFrameSeq('lg-reasoning.agui.jsonl');
    if (textSeq < 0) {
      fail('lg-reasoning has no messages frame carrying answer text — the fixture changed.');
    } else {
      await clickTimelineSeq(page, textSeq);
      const derived = page.locator('section[aria-label="Derived"]');
      if (!(await derived.isVisible())) {
        fail(`selecting lg-reasoning seq ${String(textSeq)} shows no Derived section (L14).`);
      } else {
        const listed = await derived.innerText();
        if (!listed.includes('TEXT_MESSAGE_CONTENT')) {
          fail(`the Derived section of seq ${String(textSeq)} reads ${JSON.stringify(listed)}; it lists no TEXT_MESSAGE_CONTENT.`);
        }
      }
      const payload = (await page.locator('section[aria-label="Payload"]').innerText()).trim();
      const fault = FAULT_WORDS.exec(payload);
      if (fault !== null) {
        fail(`the Payload of a LangGraph messages frame says "${fault[0]}": ${JSON.stringify(payload.slice(0, 200))}.`);
      }
      if (!payload.includes('AIMessageChunk')) {
        fail(`the Payload of a LangGraph messages frame does not show its decoded JSON: ${JSON.stringify(payload.slice(0, 200))}.`);
      }
    }
    await page.screenshot({ path: join(outDir, 'langgraph-timeline.png'), fullPage: true });

    await openMessages(page);
    const collapsed = await page.$eval('.agui-messages', (el) => (el as HTMLElement).innerText);
    if (!collapsed.includes('Step-by-step reasoning')) {
      fail('the lg-reasoning answer ("Step-by-step reasoning…") is not visible in Messages.');
    }
    const disclosure = page.locator('button[aria-label^="Reasoning "]');
    if ((await disclosure.count()) !== 1) {
      fail(`Messages drew ${String(await disclosure.count())} reasoning disclosures for lg-reasoning, expected 1.`);
    } else {
      // M3: the reasoning body is not merely hidden, it is not built.
      if (collapsed.includes('Solving apple')) {
        fail('the lg-reasoning reasoning body is rendered before it is asked for (M3).');
      }
      await disclosure.click();
      const expanded = await page.$eval('.agui-messages', (el) => (el as HTMLElement).innerText);
      if (!expanded.includes('Solving apple')) {
        fail('expanding the lg-reasoning reasoning did not reveal its content.');
      }
      await disclosure.click();
    }
    await page.screenshot({ path: join(outDir, 'langgraph-messages.png'), fullPage: true });

    await openRuns(page);
    const runs = await runTable(page);
    const events = cellOf(runs[0], 'events')?.text.replace(/[^0-9]/g, '');
    if (runs.length !== 1 || runs[0]?.outcome !== 'finished' || events !== '1213') {
      fail(
        `lg-reasoning's Runs tab reads ${JSON.stringify(runs.map((row) => [row.runId, row.outcome, cellOf(row, 'events')?.text]))}; ` +
          'expected one finished run of 1213 events.',
      );
    }
    await page.screenshot({ path: join(outDir, 'langgraph-runs.png'), fullPage: true });

    await openSession(page);
    const protocol = await sessionRow(page, 'Protocol');
    if (protocol !== 'LangGraph Platform') {
      fail(`Session's Protocol row reads ${JSON.stringify(protocol)} for lg-reasoning, expected "LangGraph Platform" (L15).`);
    }
    await page.screenshot({ path: join(outDir, 'langgraph-session.png'), fullPage: true });

    if (session.errors.length > 0) {
      fail(`the lg-reasoning capture logged errors: ${session.errors.join(' | ')}`);
    }
    await session.close();
  }

  /* --- lg-subgraph: the subgraph is its own run, under its parent (L11) --- */
  {
    const session = await openPanel(browser, origin, { scheme: 'light' });
    await importFixture(session.page, join(fixtureDir, 'lg-subgraph.agui.jsonl'));
    await openRuns(session.page);
    const runs = await runTable(session.page);
    if (
      runs.length !== 2 ||
      !(runs[1]?.runId.endsWith('/research:t1') ?? false) ||
      runs.some((row) => row.outcome !== 'finished')
    ) {
      fail(
        `lg-subgraph's Runs tab reads ${JSON.stringify(runs.map((row) => [row.runId, row.outcome]))}; ` +
          'expected two finished runs, the second ending /research:t1.',
      );
    }
    await session.page.screenshot({ path: join(outDir, 'langgraph-subgraph-runs.png'), fullPage: true });
    if (session.errors.length > 0) {
      fail(`the lg-subgraph capture logged errors: ${session.errors.join(' | ')}`);
    }
    await session.close();
  }
}

/* -------------------------------------------------------------------------- */

function report(): never {
  console.error(`FAIL: ${String(failures.length)} visual invariant(s) violated:\n`);
  for (const failure of failures) console.error(`  - ${failure}\n`);
  process.exit(1);
}

async function main(): Promise<void> {
  if (!existsSync(join(distDir, PANEL_PATH))) {
    console.error(`FAIL: ${join(distDir, PANEL_PATH)} does not exist. Run \`pnpm build\` first.`);
    process.exit(1);
  }
  // Diagnostic only. Whether a stylesheet reaches the document is decided by the computed
  // styles below, not by grepping the HTML — the CSS may arrive by link, by inline <style>, or
  // through the module graph, and only the browser knows which of those actually worked.
  const html = readFileSync(join(distDir, PANEL_PATH), 'utf8');
  const htmlMentionsCss = /<link[^>]+stylesheet/i.test(html) || /<style/i.test(html);

  mkdirSync(outDir, { recursive: true });
  const server = await startServer(distDir);
  const browser = await chromium.launch();

  let painted: Record<string, string> = {};
  try {
    painted = await checkPaint(browser, server.origin, htmlMentionsCss);
    // Asserting on rows in a panel that is not painting tells you nothing the paint phase has
    // not already said, and buries the diagnosis under consequential failures.
    if (failures.length === 0) await checkTabs(browser, server.origin);
    if (failures.length === 0) await checkUnreachableControls(browser, server.origin);
    if (failures.length === 0) await checkNotRegisteredBanner(browser, server.origin);
    if (failures.length === 0) await checkFixtures(browser, server.origin);
    if (failures.length === 0) await checkSession(browser, server.origin);
    if (failures.length === 0) await checkMessages(browser, server.origin);
    if (failures.length === 0) await checkState(browser, server.origin);
    if (failures.length === 0) await checkRuns(browser, server.origin);
    if (failures.length === 0) await checkNarrow(browser, server.origin);
    if (failures.length === 0) await checkRunPicker(browser, server.origin);
    if (failures.length === 0) await checkUiLayout(browser, server.origin);
    if (failures.length === 0) await checkLangGraph(browser, server.origin);
    if (failures.length === 0) await checkSignals(browser, server.origin);
    if (failures.length === 0) await checkUi(browser, server.origin);
    if (failures.length === 0) await checkSimulate(browser, server.origin);
    if (failures.length === 0) await checkExport(browser, server.origin);
  } finally {
    await browser.close();
    await server.close();
  }

  // Outside the `finally` above because it runs its own browser: the extension only loads through
  // `launchPersistentContext`, which cannot share the headless-shell instance the phases above use.
  if (failures.length === 0) await checkExportInExtension();

  if (failures.length > 0) report();

  console.log('panel renders in both schemes:');
  for (const [scheme, colours] of Object.entries(painted)) {
    console.log(`  ${scheme}: body ${colours} — ${join(outDir, `panel-${scheme}.png`)}`);
  }
  console.log(
    `every tab draws real content in both schemes, with every focus ring whole — ` +
      `${outDir}/tab-{${TABS.map(({ id }) => id).join(',')}}-{light,dark}.png`,
  );
  console.log('panel renders real captures:');
  console.log(
    `  happy-run: 15 rows, 0 annotated, badge "0 issues" — ${outDir}/timeline-happy.png`,
  );
  console.log(
    `  malformed: rows ${MALFORMED_ISSUE_SEQS.join(', ')} annotated, badge "3 issues", ` +
      `filter leaves exactly those — ${outDir}/timeline-malformed.png`,
  );
  console.log(
    `  partial decode: warned on import and after a tab switch — ${outDir}/partial-import.png`,
  );
  console.log('Session reports /info agent discovery in both of its states (done-when #2):');
  console.log(
    `  with agents: version and multi-route mode named, a2ui_chat and default listed, an ` +
      `unwritten description drawn apart from a written one — ${outDir}/session-agents.png`,
  );
  console.log(
    `  without: says no /info response was seen and why that is ordinary, with no fault wording ` +
      `and no empty list — ${outDir}/session-no-info.png`,
  );
  console.log('Messages renders in every state design §8 names:');
  console.log(`  empty: says so rather than showing a blank pane — ${outDir}/messages-empty.png`);
  console.log(
    `  imported: request turn, m_1, tc_1 in order; the jump selects seq 3 scoped to r_happy — ` +
      `${outDir}/messages-happy.png`,
  );
  console.log(
    `  issues: the failed-args row is tinted apart from its neighbour, reasoning is collapsed, ` +
      `streaming is flagged — ${outDir}/messages-edge.png`,
  );
  console.log(
    `  redacted: placeholders, structure kept, arguments reported redacted rather than broken — ` +
      `${outDir}/messages-redacted.png`,
  );
  console.log(
    `  redacted: a clean capture stays clean — badge "0 issues", no tinted rows — ` +
      `${outDir}/timeline-redacted.png`,
  );
  console.log('State renders in every state design §8 names:');
  console.log(`  empty: says so rather than showing a blank pane — ${outDir}/state-empty.png`);
  console.log(
    `  issues: 7 scrubber positions laid out left to right, 4 and 6 marked red in place, the ` +
      `failing op named "operation 2 of 2" — ${outDir}/state-edge.png, ${outDir}/state-failed-frame.png`,
  );
  console.log(
    `  malformed: the snapshot at seq 8 then the refused delta at seq 9 — ${outDir}/state-malformed.png`,
  );
  console.log(
    `  redacted: placeholders, paths kept, the same two failures still marked in place — ` +
      `${outDir}/state-redacted.png`,
  );
  console.log('Runs renders in every state design §8 names:');
  console.log(`  empty: says so rather than drawing a bare header — ${outDir}/runs-empty.png`);
  console.log(
    `  imported: 4 runs in 8 aligned columns through the virtual list; absent duration and TTFT ` +
      `drawn apart from measured ones — ${outDir}/runs-edge.png`,
  );
  console.log(
    `  issues: the error outcome and the toned issue count are painted apart from a clean run — ` +
      `${outDir}/runs-edge.png`,
  );
  console.log(
    `  R2: clicking r_gamma scopes the panel and leaves Timeline on seqs 11-13, seq 11 selected — ` +
      `${outDir}/runs-located.png, ${outDir}/runs-scoped.png`,
  );
  console.log(
    `  redacted: every row marked, no run gains an issue, every measurement survives — ` +
      `${outDir}/runs-redacted.png`,
  );
  console.log(
    `at ${String(NARROW_WIDTH)}px the run picker and the Issues column stay in view, and no tab changes width — ` +
      `${outDir}/narrow-run-picker.png, ${outDir}/narrow-runs.png, ${outDir}/narrow-ui.png`,
  );
  console.log(
    `with ${String(MANY_RUNS)} runs the arrow keys keep the run picker’s active option in view, down and up — ` +
      `${outDir}/run-picker-end.png`,
  );
  console.log('a LangGraph Platform capture reads as one (L11, L14, L15):');
  console.log(
    `  lg-reasoning: 1213 rows named metadata/messages/values, none labelled or summarized unparsed, badge "0 issues"; a ` +
      `text frame's Derived lists TEXT_MESSAGE_CONTENT and its Payload shows its JSON with no fault ` +
      `wording — ${outDir}/langgraph-timeline.png`,
  );
  console.log(
    `  Messages: the answer shows, the reasoning is collapsed until asked for — ${outDir}/langgraph-messages.png`,
  );
  console.log(`  Runs: one finished run of 1213 events — ${outDir}/langgraph-runs.png`);
  console.log(`  Session: Protocol reads "LangGraph Platform" — ${outDir}/langgraph-session.png`);
  console.log(
    `  lg-subgraph: two finished runs, the child ending /research:t1 — ${outDir}/langgraph-subgraph-runs.png`,
  );
  console.log('Signals (G6, G7):');
  console.log(
    `  empty: G7's sentence, no fault words — ${outDir}/signals-empty.png`,
  );
  console.log(
    `  live: two agent blocks, ${String(SIGNALS_SEED.litCells)} lit cells painted, full unclipped column names, a column click selects ` +
      `Timeline seq ${String(SIGNALS_SEED.expectedRecordSeq)}; a pseudo-event says "no matching frame" — ` +
      `${outDir}/signals.png, ${outDir}/signals-selected.png`,
  );
  console.log('UI (§14.5, U6):');
  console.log(`  empty: U6's sentence, no fault words — ${outDir}/ui-empty.png`);
  console.log(`  CopilotKit: 6 surfaces in 2 runs, exact catalog, unknown type + subtree, frame link — ${outDir}/ui-copilotkit.png`);
  console.log(`  Threadplane imported: states from the checks — ${outDir}/ui-threadplane.png`);
  console.log(
    `  Threadplane live + render report: states from the hook, exact unknown types — ` +
      `${outDir}/ui-threadplane-reported-light.png, ${outDir}/ui-threadplane-reported-dark.png`,
  );
  console.log('Simulate (§14.4, R6, R7, R9):');
  console.log(`  off: Arm disabled — "${DEVMODE_OFF_REASON}", no banner, LangGraph inferred — ${outDir}/simulate-off.png`);
  console.log(
    `  on: banner shown; one LangGraph arm reached the fake hook; the arm list reads armed → consumed run 1 of 2 — ` +
      `${outDir}/simulate-armed.png`,
  );
  console.log('the post-grant Reload control is styled (.agui-app__note-action).');
  console.log(
    'a granted origin with nothing registered for it offers re-registration and never a page ' +
      `reload — ${outDir}/capture-not-registered.png`,
  );
  console.log('panel issued no off-origin requests (requirements §11).');
  console.log('export writes a real file from a real click (design decision E1, no `downloads` permission):');
  console.log(`  served dist/: toolbar 17 lines unredacted, redacted export leaks no text, fixture .ts`);
  console.log(
    `  the extension origin (chrome-extension://…/panel.html): the same, under the extension CSP`,
  );
  console.log(
    `  Threadplane test (T6): off with its reason on happy-run; lg-reasoning saves a .spec.ts with ` +
      `MockAgentTransport and frames_1 — ${outDir}/served-export-threadplane.png`,
  );
  console.log(`  screenshots: ${outDir}/served-export-controls.png, ${outDir}/extension-export-redacted.png`);
}

await main();
