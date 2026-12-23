/**
 * Reads the panel's stylesheets for the tests in this directory. Nothing in the bundle imports it.
 *
 * The tests need the values the CSS actually states, because a copy of the palette in a test keeps
 * passing after the stylesheet changes. jsdom cannot answer that: it neither resolves `var()` in
 * computed colours nor applies `prefers-color-scheme`. This handles the CSS these files use (flat
 * rules, one level of `@media`) and is not a general parser.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

export type Theme = 'light' | 'dark';

export interface CssRule {
  /** The enclosing `@media` query, or `''` at the top level. */
  media: string;
  selectors: string[];
  declarations: Map<string, string>;
}

/** Red, green, blue (0-255) and alpha (0-1). */
export type Rgba = readonly [number, number, number, number];

const DARK = '(prefers-color-scheme: dark)';

/**
 * A stylesheet's text, by its path under `src/panel/`.
 *
 * Read from disk because Vitest replaces every imported `.css` module with an empty string, `?raw`
 * included, so an imported stylesheet would have no rules to check.
 */
export function readStylesheet(path: string): string {
  return readFileSync(resolve(import.meta.dirname, '..', path), 'utf8');
}

export function readRules(css: string): CssRule[] {
  const rules: CssRule[] = [];
  const open: string[] = [];
  let text = '';

  for (const char of css.replace(/\/\*[\s\S]*?\*\//g, '')) {
    if (char === '{') {
      // Drop any statement before the prelude, such as an `@import`.
      open.push(text.slice(text.lastIndexOf(';') + 1).trim());
      text = '';
    } else if (char === '}') {
      const prelude = open.pop() ?? '';
      if (!prelude.startsWith('@')) {
        rules.push({
          media: (open.at(-1) ?? '').replace(/^@media\s*/, ''),
          selectors: prelude.split(',').map((selector) => selector.trim().replace(/\s+/g, ' ')),
          declarations: readDeclarations(text),
        });
      }
      text = '';
    } else {
      text += char;
    }
  }
  return rules;
}

function readDeclarations(body: string): Map<string, string> {
  const declarations = new Map<string, string>();
  for (const declaration of body.split(';')) {
    const colon = declaration.indexOf(':');
    if (colon === -1) continue;
    const value = declaration.slice(colon + 1).trim().replace(/\s+/g, ' ');
    declarations.set(declaration.slice(0, colon).trim(), value);
  }
  return declarations;
}

/** The selector without the state on its end: `.agui-x[data-known='true']:hover` is still `.agui-x`. */
export function elementOf(selector: string): string {
  return selector.replace(/(?:\[[^\]]*\]|::?[\w-]+(?:\([^)]*\))?)+$/, '');
}

/** The custom properties `:root` states for one theme's block alone, with no fallback to light. */
export function rootBlock(rules: readonly CssRule[], theme: Theme): Map<string, string> {
  const media = theme === 'dark' ? DARK : '';
  const block = new Map<string, string>();
  for (const rule of rules) {
    if (rule.media !== media || !rule.selectors.includes(':root')) continue;
    for (const [name, value] of rule.declarations) {
      if (name.startsWith('--')) block.set(name, value);
    }
  }
  return block;
}

/** The custom properties in effect on `:root` for one theme: dark overrides the light base. */
export function rootProperties(rules: readonly CssRule[], theme: Theme): Map<string, string> {
  const light = rootBlock(rules, 'light');
  return theme === 'light' ? light : new Map([...light, ...rootBlock(rules, 'dark')]);
}

/** Follows `var()` references to a colour. Throws on a missing property or a value it cannot read. */
export function resolveColor(value: string, properties: ReadonlyMap<string, string>): Rgba {
  const reference = /^var\((--[\w-]+)\)$/.exec(value);
  if (reference?.[1] !== undefined) {
    const next = properties.get(reference[1]);
    if (next === undefined) throw new Error(`${reference[1]} is not defined`);
    return resolveColor(next, properties);
  }

  const hex = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(value);
  if (hex !== null) {
    return [parseInt(hex[1]!, 16), parseInt(hex[2]!, 16), parseInt(hex[3]!, 16), 1];
  }
  const rgba = /^rgba\((\d+), (\d+), (\d+), ([\d.]+)\)$/.exec(value);
  if (rgba !== null) {
    return [Number(rgba[1]), Number(rgba[2]), Number(rgba[3]), Number(rgba[4])];
  }
  throw new Error(`not a colour this reader knows: ${value}`);
}
