/**
 * Every rule asks for a font and a weight that ship.
 *
 * A weight with no file is not an error anywhere: the browser takes the nearest file, or thickens it
 * itself. `scripts/verify-build.ts` checks that the files are in the build; this checks that the rules
 * ask for nothing else.
 */
import { expect, test } from 'vitest';
import { elementOf, readRules, readStylesheet } from './read-css';

const MONO = 'var(--agui-font-mono)';
const rules = readRules(readStylesheet('panel.css'));

/** What any rule sets in the mono family. A weight for the same element is often in another rule. */
const monoElements = new Set(
  rules
    .filter((rule) => rule.declarations.get('font-family') === MONO)
    .flatMap((rule) => rule.selectors.map(elementOf)),
);

function declared(property: string): { where: string; value: string; mono: boolean }[] {
  const found = rules.flatMap((rule) => {
    const value = rule.declarations.get(property);
    if (value === undefined) return [];
    const mono = rule.selectors.some((selector) => monoElements.has(elementOf(selector)));
    return [{ where: rule.selectors.join(', '), value, mono }];
  });
  // None would mean the stylesheet was not read, and would pass.
  expect(found.length).toBeGreaterThan(0);
  return found;
}

test('every font family is one of the two variables', () => {
  const families = ['var(--agui-font-ui)', MONO, 'inherit'];
  expect(declared('font-family').filter(({ value }) => !families.includes(value))).toEqual([]);
});

/** The same id in two faces, one of them in the list under the button, reads as two different things. */
test('the shell sets a run id in mono everywhere it names one', () => {
  const ids = ['.agui-run-option__id', '.agui-run-selector__run-id', '.agui-scope__run-id'];
  expect(ids.filter((id) => !monoElements.has(id))).toEqual([]);
});

test('every weight has a file', () => {
  const shipped = ({ mono }: { mono: boolean }) => (mono ? ['400', '600'] : ['400', '500', '600']);
  expect(declared('font-weight').filter((rule) => !shipped(rule).includes(rule.value))).toEqual([]);
});

test('no text is smaller than 11px', () => {
  // The severity mark is a shape drawn with a character, hidden from assistive technology.
  const text = declared('font-size').filter(({ where }) => !where.includes('.agui-issue-badge__dot'));
  expect(text.filter(({ value }) => value.endsWith('px') && parseFloat(value) < 11)).toEqual([]);
});

test('the elements a browser bolds by default are set to the bold that ships', () => {
  const bolded = rules.filter((rule) => rule.declarations.get('font-weight') === '600');
  const selectors = new Set(bolded.flatMap((rule) => rule.selectors));
  const missing = ['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'strong', 'th'].filter((tag) => !selectors.has(tag));
  expect(missing).toEqual([]);
});
