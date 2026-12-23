/**
 * Every text colour in the panel reaches 4.5:1 on the ground it sits on, in both themes.
 *
 * Two things here are easy to get wrong. Most tints are translucent, so a ratio only means something
 * once the tint is composited over what is beneath it. And muted text that passes on white fails on
 * a hovered, selected or tinted row, so the rules are read from the stylesheet rather than listed.
 *
 * What it does not cover, because it reads rules and not the rendered page:
 * - A new background variable that holds text of several colours. Add it to `TINTS`.
 * - A rule that sets its own text colour and also holds text of another colour. Add its selector to
 *   `MIXED_TEXT`.
 * - Text on a parent's background, where the parent is not one of the tints or plain grounds.
 * - The cascade. Each rule is measured with the values it states itself.
 */
import { describe, expect, test } from 'vitest';
import {
  type CssRule,
  type Rgba,
  type Theme,
  elementOf,
  readRules,
  readStylesheet,
  resolveColor,
  rootBlock,
  rootProperties,
} from './read-css';

const MINIMUM = 4.5;
/**
 * How far apart two fills must be to read as different, as an OKLab distance times 100. The warning
 * tint is the selection yellow at another opacity, 1.9 to 3.0 away, and could not be told from it. The
 * closest pair that can be, the error tint in the light theme, is 3.6.
 */
const DISTINCT = 3.3;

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
  'track',
];
/** Tracks that hold no text of their own: bars in one, and ticks with their own background in the other. */
const TEXTLESS = ['.agui-waterfall__track', '.agui-scrub'];
/** Rules that set a text colour and also hold text of another one. This block holds a muted list. */
const MIXED_TEXT = ['.agui-drop__partial'];

/** What a `color` or `background` may be besides `var(--agui-...)`. None of these is a new colour. */
const PLAIN: Record<string, readonly string[]> = {
  color: ['inherit', 'currentcolor'],
  background: ['none', 'transparent'],
  'background-color': ['transparent'],
  'background-image': ['none'],
};
/**
 * The declarations that may paint a hatch, as `selector { property }`. A ratio cannot be taken from a
 * pattern, so only a mark that holds no text may have one, and its colours are still `--agui` names.
 */
const HATCHES = [
  '.agui-waterfall__stall { background }',
  ".agui-waterfall__bar[data-open='true'] { background-image }",
];
/** A gradient whose colour stops are `--agui` names or nothing at all. */
const HATCH =
  /^repeating-linear-gradient\(\s?\d+deg(?:, (?:var\(--agui-[\w-]+\)|transparent)(?: \d+(?:px)?){2})+\s?\)$/;
const STATE_TEXT = ['danger', 'warning', 'severity-error', 'severity-warning', 'severity-info'];
const JSON_TEXT = ['json-key', 'json-string', 'json-number', 'json-keyword'];
/**
 * Every colour set as text by a rule with no background of its own, whichever rule it is. A rule that
 * has one is measured on it instead.
 */
const TEXT_IN_USE = new Set(
  panelRules
    .filter((rule) => backgroundOf(rule) === undefined)
    .map((rule) => aguiName(rule.declarations.get('color')))
    .filter((name) => name !== undefined),
) as Set<string>;
const KINDS = ['bar-run', 'bar-message', 'bar-tool', 'bar-step', 'bar-error'];

/** The name in `var(--agui-<name>)`, or undefined for any other value. */
function aguiName(value: string | undefined): string | undefined {
  return /^var\(--agui-([\w-]+)\)$/.exec(value ?? '')?.[1];
}

/** The `--agui-*` name a rule paints behind its text, by either property. The later one wins. */
function backgroundOf(rule: CssRule): string | undefined {
  const painted = [...rule.declarations].filter(
    ([property]) => property === 'background' || property === 'background-color',
  );
  return aguiName(painted.at(-1)?.[1]);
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

/** The distance between two opaque colours in OKLab, times 100. Luminance alone misses a change of hue. */
function distance(a: Rgba, b: Rgba): number {
  const oklab = ([r, g, b]: Rgba): [number, number, number] => {
    const linear = (channel: number) => {
      const c = channel / 255;
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    };
    const [lr, lg, lb] = [linear(r), linear(g), linear(b)];
    const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
    const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
    const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
    return [
      0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
      1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
      0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
    ];
  };
  const [from, to] = [oklab(a), oklab(b)];
  return 100 * Math.hypot(from[0] - to[0], from[1] - to[1], from[2] - to[2]);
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

test('the distance is the OKLab one', () => {
  // White to black is the whole lightness range. Published OKLab for #FF0000 is (0.628, 0.225, 0.126).
  expect(distance([255, 255, 255, 1], [0, 0, 0, 1])).toBeCloseTo(100, 1);
  expect(distance([255, 0, 0, 1], [0, 0, 0, 1])).toBeCloseTo(100 * Math.hypot(0.628, 0.225, 0.126), 1);
});

test('every --agui colour is a reference to a token', () => {
  for (const theme of ['light', 'dark'] as const) {
    const colours = [...rootBlock(panelRules, theme)].filter(([name]) => /^--agui-(?!font-)/.test(name));
    expect(colours.length).toBeGreaterThan(0);
    for (const [name, value] of colours) expect(value, name).toMatch(/^var\(--tp-[\w-]+\)$/);
  }
});

/**
 * The ratio tests follow `var(--agui-...)` and skip anything else, so a colour written any other way
 * would go unmeasured. This is what makes skipping safe.
 */
test('every rule paints with the --agui names', () => {
  // Hex, colour functions, and tokens used without going through an `--agui` name.
  const rawColour = /#[0-9a-f]{3,8}\b|\b(?:rgb|hsl|hwb|lab|lch|oklab|oklch|color|color-mix)a?\(|var\(--tp-/i;
  const unexpected: string[] = [];
  const used = new Set<string>();
  for (const rule of panelRules) {
    if (rule.selectors.includes(':root')) continue;
    for (const [property, value] of rule.declarations) {
      // Redefining a name for one selector is a mapping, like the ones on `:root`.
      if (property.startsWith('--agui-') && /^var\(--tp-[\w-]+\)$/.test(value)) continue;
      const plain = PLAIN[property];
      const allowed =
        plain === undefined
          ? !rawColour.test(value)
          : aguiName(value) !== undefined || plain.includes(value.toLowerCase());
      if (allowed) continue;
      const where = `${rule.selectors.join(', ')} { ${property} }`;
      if (HATCHES.includes(where) && HATCH.test(value)) used.add(where);
      else unexpected.push(`${where}: ${value}`);
    }
  }
  expect(unexpected).toEqual([]);
  // An entry nothing uses would excuse the next pattern written there.
  expect([...used].sort()).toEqual([...HATCHES].sort());
});

/**
 * Yellow means "this one is selected", and stops meaning it as soon as a button or a link is yellow
 * too. The dark theme's focus ring is the same yellow by way of `--agui-focus`, not of the accent.
 */
test('the accent paints selection and nothing else', () => {
  const uses = panelRules
    .filter((rule) => !rule.selectors.includes(':root'))
    .filter((rule) => [...rule.declarations.values()].some((value) => value.includes('--agui-accent)')))
    .flatMap((rule) => rule.selectors);
  expect(uses.length).toBeGreaterThan(0);
  expect(uses.filter((selector) => !/\[aria-(?:selected|checked)='true'\]$/.test(selector))).toEqual([]);
});

test('every focus ring is drawn in the focus colour', () => {
  const rings = panelRules.filter((rule) => rule.selectors.some((s) => s.includes(':focus-visible')));
  expect(rings.length).toBeGreaterThan(0);
  for (const rule of rings) {
    expect(rule.declarations.get('outline'), rule.selectors.join(', ')).toBe('2px solid var(--agui-focus)');
  }
});

/** The browser's own placeholder grey is one value for both themes, and 4.1:1 on the dark ground. */
test('placeholders are drawn in the muted colour', () => {
  const rule = panelRules.find(({ selectors }) => selectors.includes('::placeholder'));
  expect(rule?.declarations.get('color')).toBe('var(--agui-fg-muted)');
});

/**
 * Opacity fades text with everything else in the element, and a ratio taken from `color` misses it.
 * Contrast does not apply to a disabled control, so those are the only rules that may use it.
 */
test('only a disabled control is faded', () => {
  const faded = panelRules
    .filter((rule) => rule.declarations.has('opacity'))
    .flatMap((rule) => rule.selectors)
    .filter((selector) => !selector.replace(/:not\([^)]*\)/g, '').endsWith(':disabled'));
  expect(faded).toEqual([]);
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
      failures(
        ['pressed-bg', 'pressed-hover'].map(
          (ground) => [`pressed-fg on ${ground}`, color('pressed-fg'), color(ground)] as const,
        ),
      ),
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
      const background = backgroundOf(rule);
      const text = aguiName(rule.declarations.get('color'));
      if (background === undefined || text === undefined) continue;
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
      const tint = backgroundOf(rule);
      if (tint === undefined || !TINTS.includes(tint)) continue;
      // A rule with its own text colour is covered above, unless it holds text of another one too.
      const container = rule.selectors.filter(
        (selector) =>
          !TEXTLESS.includes(selector) &&
          (!rule.declarations.has('color') || MIXED_TEXT.includes(selector)),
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

  /**
   * A selected row among tinted ones has to stand out by its fill: in the event list it gets no other mark. The rows
   * are found by their selection rule, so a new selectable list is covered without being named here.
   */
  test('no other fill on a selectable row looks like selection', () => {
    const selectable = new Set(
      panelRules
        .filter((rule) => backgroundOf(rule) === 'row-selected')
        .flatMap((rule) => rule.selectors)
        .filter((selector) => /\[(?:aria-(?:selected|current|pressed)|data-selected)='true'\]$/.test(selector))
        .map(elementOf),
    );
    const alike: string[] = [];
    const checked = new Set<string>();
    for (const rule of panelRules) {
      const fill = backgroundOf(rule);
      if (fill === undefined || fill === 'row-selected') continue;
      for (const selector of rule.selectors.filter((s) => selectable.has(elementOf(s)))) {
        checked.add(selector);
        for (const [ground, paint] of Object.entries(grounds)) {
          const apart = distance(over(color(fill), paint), over(color('row-selected'), paint));
          if (apart < DISTINCT) alike.push(`${fill} over ${ground} (${selector}): ${apart.toFixed(1)}`);
        }
      }
    }
    // The two severities that do fill a row. Without them this would pass on hover fills alone.
    expect([...checked]).toEqual(
      expect.arrayContaining([".agui-event-row[data-severity='error']", ".agui-event-row[data-severity='info']"]),
    );
    expect(alike).toEqual([]);
  });

  test('the kind colours differ in lightness, not only in hue', () => {
    const values = KINDS.map((name) => luminance(color(name)) * 100);
    expect(Math.max(...values) - Math.min(...values)).toBeGreaterThanOrEqual(25);
  });
});
