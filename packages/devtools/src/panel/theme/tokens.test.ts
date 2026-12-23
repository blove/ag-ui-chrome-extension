import { describe, expect, test } from 'vitest';
import { readRules, readStylesheet, rootBlock } from './read-css';

/** Every vendored token, as [light, dark]. A re-sync that changes a value changes it here too. */
const TOKENS: Record<string, readonly [light: string, dark: string]> = {
  // Section 1: from design-tokens.
  '--tp-canvas': ['#FFFFFF', '#111111'],
  '--tp-surface': ['#FFFFFF', '#1C1C1C'],
  '--tp-surface-tinted': ['#FBFBFB', '#2C2C2C'],
  '--tp-surface-dim': ['#F5F5F5', '#0A0A0A'],
  '--tp-border': ['#E5E5E5', '#2D2D2D'],
  '--tp-border-strong': ['#C8C8C8', '#3C3C3C'],
  '--tp-text': ['#0A0A0A', '#F5F5F5'],
  '--tp-text-secondary': ['#464646', '#C8C8C8'],
  '--tp-text-muted': ['#737373', '#A0A0A0'],
  '--tp-signal': ['#FFAF00', '#FFAF00'],
  '--tp-scope': ['#15253E', '#15253E'],
  '--tp-alert': ['#FF3200', '#FF3200'],
  '--tp-ink': ['#0A0A0A', '#0A0A0A'],
  '--tp-chat-purple': ['#5A00C8', '#5A00C8'],
  // Section 2: extension-local.
  '--tp-track': ['#F2F2F2', '#1E1E1E'],
  '--tp-selection': ['rgba(255, 175, 0, 0.18)', 'rgba(255, 175, 0, 0.16)'],
  '--tp-kind-run': ['#8A8F98', '#6B7079'],
  '--tp-kind-message': ['#15253E', '#8FB3E8'],
  '--tp-kind-tool': ['#FFAF00', '#FFAF00'],
  '--tp-kind-step': ['#5A00C8', '#A98BF0'],
  '--tp-kind-error': ['#FF3200', '#FF3200'],
  '--tp-issue-bg': ['rgba(255, 50, 0, 0.10)', 'rgba(255, 50, 0, 0.18)'],
  '--tp-issue-text': ['#B32400', '#FF8A66'],
  '--tp-warning-bg': ['rgba(255, 175, 0, 0.12)', 'rgba(255, 175, 0, 0.12)'],
  '--tp-warning-text': ['#8A4B00', '#FFC233'],
  '--tp-info-bg': ['rgba(21, 37, 62, 0.06)', 'rgba(143, 179, 232, 0.10)'],
  '--tp-info-text': ['#15253E', '#8FB3E8'],
  '--tp-json-string': ['#15253E', '#8FB3E8'],
  '--tp-json-number': ['#5A00C8', '#A98BF0'],
  '--tp-shadow': ['rgba(0, 0, 0, 0.25)', 'rgba(0, 0, 0, 0.25)'],
  '--tp-stripe': ['rgba(255, 255, 255, 0.45)', 'rgba(255, 255, 255, 0.45)'],
};

const rules = readRules(readStylesheet('theme/threadplane-tokens.css'));

describe.each([
  ['light', 0],
  ['dark', 1],
] as const)('the vendored tokens, %s', (theme, column) => {
  // Each block states every token itself. A dark value left out would silently show the light one.
  test('the block states exactly the expected names and values', () => {
    const expected = Object.fromEntries(
      Object.entries(TOKENS).map(([name, values]) => [name, values[column]]),
    );
    expect(Object.fromEntries(rootBlock(rules, theme))).toEqual(expected);
  });
});
