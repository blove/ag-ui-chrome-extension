/**
 * Every text colour in the panel reaches 4.5:1 on the ground it sits on, in both themes.
 *
 * Two things here are easy to get wrong. Most tints are translucent, so a ratio only means something
 * once the tint is composited over what is beneath it. And muted text that passes on white fails on
 * a hovered, selected or tinted row, so the row rules are read from the stylesheet rather than
 * listed: a new tinted rule is checked without anyone remembering to add it.
 */
import { describe, expect, test } from 'vitest';
import {
  type Rgba,
  type Theme,
  readRules,
  readStylesheet,
  resolveColor,
  rootBlock,
  rootProperties,
} from './read-css';

const MINIMUM = 4.5;

const tokenRules = readRules(readStylesheet('theme/threadplane-tokens.css'));
const panelRules = readRules(readStylesheet('panel.css'));
const rules = [...tokenRules, ...panelRules];

/** Backgrounds a row or a block can take while it still holds text of several colours. */
const TINTS = [
  'hover',
  'row-hover',
  'row-selected',
  'severity-error-bg',
  'severity-warning-bg',
  'severity-info-bg',
  'danger-bg',
  'warning-bg',
];
const STATE_TEXT = ['danger', 'warning', 'severity-error', 'severity-warning', 'severity-info'];
const JSON_TEXT = ['json-key', 'json-string', 'json-number', 'json-keyword'];
/**
 * Every other colour some rule sets as text, whichever rule it is. The accent is skipped because it
 * marks selection and is not a text colour: the rules that still use it as one are being moved to the
 * pressed colours, and the skip goes when none is left. `bg` is only ever text on a filled mark.
 */
const TEXT_IN_USE = new Set(
  panelRules
    .map((rule) => aguiName(rule.declarations.get('color')))
    .filter((name) => name !== undefined && name !== 'accent' && name !== 'bg'),
) as Set<string>;
const KINDS = ['bar-run', 'bar-message', 'bar-tool', 'bar-step'];

/** The name in `var(--agui-<name>)`, or undefined for any other value. */
function aguiName(value: string | undefined): string | undefined {
  return /^var\(--agui-([\w-]+)\)$/.exec(value ?? '')?.[1];
}

function over(top: Rgba, ground: Rgba): Rgba {
  const mix = (i: 0 | 1 | 2) => top[i] * top[3] + ground[i] * (1 - top[3]);
  return [mix(0), mix(1), mix(2), 1];
}

/** WCAG relative luminance, 0 to 1. */
function luminance([r, g, b]: Rgba): number {
  const linear = (channel: number) => {
    const c = channel / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}

function ratio(text: Rgba, ground: Rgba): number {
  const [light, dark] = [luminance(over(text, ground)), luminance(ground)].sort((a, b) => b - a);
  return (light! + 0.05) / (dark! + 0.05);
}

/** `:root`'s properties, plus any the panel redefines for this exact selector. */
function propertiesAt(selector: string, theme: Theme): Map<string, string> {
  const properties = rootProperties(rules, theme);
  for (const rule of panelRules) {
    if (rule.media !== '' || !rule.selectors.includes(selector)) continue;
    for (const [name, value] of rule.declarations) {
      if (name.startsWith('--')) properties.set(name, value);
    }
  }
  return properties;
}

test('the ratio is the WCAG one', () => {
  expect(ratio([0, 0, 0, 1], [255, 255, 255, 1])).toBeCloseTo(21, 5);
  expect(ratio([118, 118, 118, 1], [255, 255, 255, 1])).toBeCloseTo(4.54, 2);
  // Half-transparent black over white is mid grey, not black.
  expect(over([0, 0, 0, 0.5], [255, 255, 255, 1])).toEqual([127.5, 127.5, 127.5, 1]);
});

test('every --agui colour is a reference to a token', () => {
  for (const theme of ['light', 'dark'] as const) {
    const colours = [...rootBlock(panelRules, theme)].filter(([name]) => name.startsWith('--agui-'));
    expect(colours.length).toBeGreaterThan(0);
    for (const [name, value] of colours) expect(value, name).toMatch(/^var\(--tp-[\w-]+\)$/);
  }
});

describe.each(['light', 'dark'] as const)('%s', (theme) => {
  const root = rootProperties(rules, theme);
  const color = (name: string, properties = root) => resolveColor(`var(--agui-${name})`, properties);
  /** The two opaque grounds everything else is drawn on. */
  const grounds = { bg: color('bg'), surface: color('surface') };

  /** Collected, so one run names every failing pair rather than the first. */
  function failures(pairs: Iterable<readonly [label: string, text: Rgba, ground: Rgba]>): string[] {
    const failing: string[] = [];
    let checked = 0;
    for (const [label, text, ground] of pairs) {
      checked += 1;
      const measured = ratio(text, ground);
      if (measured < MINIMUM) failing.push(`${label}: ${measured.toFixed(2)}`);
    }
    // No pairs would mean the stylesheet was not read, and would pass.
    expect(checked).toBeGreaterThan(0);
    return failing;
  }

  test('text on the panel ground and the chrome bands', () => {
    const names = new Set(['fg', 'fg-muted', ...STATE_TEXT, ...JSON_TEXT, ...TEXT_IN_USE]);
    expect(
      failures(
        Object.entries(grounds).flatMap(([ground, paint]) =>
          [...names].map((name) => [`${name} on ${ground}`, color(name), paint] as const),
        ),
      ),
    ).toEqual([]);
  });

  test('a pressed control', () => {
    expect(
      failures([['pressed-fg on pressed-bg', color('pressed-fg'), color('pressed-bg')]]),
    ).toEqual([]);
  });

  test('each state colour on its own background', () => {
    const pairs = STATE_TEXT.flatMap((name) =>
      Object.entries(grounds).map(
        ([ground, paint]) =>
          [`${name} on ${name}-bg over ${ground}`, color(name), over(color(`${name}-bg`), paint)] as const,
      ),
    );
    expect(failures(pairs)).toEqual([]);
  });

  test('every rule that sets both a text colour and a background', () => {
    const pairs: [string, Rgba, Rgba][] = [];
    // A pill can sit on a plain ground or on a row that is itself tinted.
    const beneath = Object.entries(grounds).flatMap(([name, paint]) => [
      [name, paint] as const,
      ...['row-hover', 'row-selected', 'severity-error-bg'].map(
        (tint) => [`${tint} over ${name}`, over(color(tint), paint)] as const,
      ),
    ]);
    for (const rule of panelRules) {
      const background = aguiName(rule.declarations.get('background'));
      const text = aguiName(rule.declarations.get('color'));
      // The accent is skipped here for the reason given at TEXT_IN_USE.
      if (background === undefined || text === undefined || text === 'accent') continue;
      for (const selector of rule.selectors) {
        const properties = propertiesAt(selector, theme);
        for (const [name, paint] of beneath) {
          pairs.push([
            `${text} on ${background} over ${name} (${selector})`,
            color(text, properties),
            over(color(background, properties), paint),
          ]);
        }
      }
    }
    expect(failures(pairs)).toEqual([]);
  });

  test('every hovered, selected or tinted row, for each text colour it can hold', () => {
    const pairs: [string, Rgba, Rgba][] = [];
    for (const rule of panelRules) {
      const tint = aguiName(rule.declarations.get('background'));
      if (tint === undefined || !TINTS.includes(tint)) continue;
      // A rule with its own text colour is a leaf and is covered above, apart from this one block,
      // which holds a muted list.
      const container = rule.selectors.filter(
        (selector) => !rule.declarations.has('color') || selector === '.agui-drop__partial',
      );
      const names = ['fg', 'fg-muted', ...STATE_TEXT];
      // Selected rows never hold a JSON tree.
      if (tint !== 'row-selected') names.push(...JSON_TEXT);
      for (const selector of container) {
        const properties = propertiesAt(selector, theme);
        const secondary = resolveColor('var(--tp-text-secondary)', properties);
        for (const [ground, paint] of Object.entries(grounds)) {
          const row = over(color(tint, properties), paint);
          const where = `on ${tint} over ${ground} (${selector})`;
          pairs.push([`secondary ${where}`, secondary, row]);
          for (const name of names) pairs.push([`${name} ${where}`, color(name, properties), row]);
        }
      }
    }
    expect(failures(pairs)).toEqual([]);
  });

  test('the kind colours differ in lightness, not only in hue', () => {
    const values = KINDS.map((name) => luminance(color(name)) * 100);
    expect(Math.max(...values) - Math.min(...values)).toBeGreaterThanOrEqual(25);
  });
});
