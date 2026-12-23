import { describe, expect, expectTypeOf, it } from 'vitest';
import type { PanelState, TabId } from '../model/panel-types';
import type { TabDeclaration, TabDescriptor } from './tab-context';
import { defineTabs, tabById, tabPanelId, TABS } from './registry';

/**
 * The tab ids, in strip order, written out by hand on purpose.
 *
 * Everything else derives this list from the registry, so nothing else can notice the registry
 * being wrong. The ids reach DOM ids, the visual gates and every `selectTab` caller; changing one is
 * a decision, and this is where it is made.
 */
const CONTRACT = ['timeline', 'runs', 'state', 'messages', 'ui', 'signals', 'simulate', 'session'] as const;

function tab<const Id extends string>(id: Id, order: number): TabDescriptor & { readonly id: Id } {
  return {
    id,
    label: id,
    order,
    render: () => {
      throw new Error('not rendered here');
    },
  };
}

describe('the tab registry', () => {
  it('lists the eight tabs in contract order', () => {
    expect(TABS.map((t) => t.id)).toEqual([...CONTRACT]);
  });

  it('types TabId as exactly the registered ids', () => {
    // Checked by `pnpm typecheck`, not at run time: a tab added, removed or misspelled fails there.
    expectTypeOf<TabId>().toEqualTypeOf<(typeof CONTRACT)[number]>();
    expectTypeOf<PanelState['tab']>().toEqualTypeOf<TabId>();
    // @ts-expect-error — an id nobody registered. If this line stops erroring, TabId widened to string.
    const bad: TabId = 'nope';
    expect(TABS.some((t) => t.id === bad)).toBe(false);
  });

  it('declares each tab as plain data a page could send', () => {
    for (const { id, label, order } of TABS) {
      const declaration: TabDeclaration = { id, label, order };
      expect(JSON.parse(JSON.stringify(declaration))).toEqual(declaration);
    }
  });

  it('defineTabs orders by `order`, whatever order the tabs are listed in', () => {
    const tabs = defineTabs([tab('last', 30), tab('first', 10), tab('middle', 20)]);
    expect(tabs.map((t) => t.id)).toEqual(['first', 'middle', 'last']);
    expectTypeOf<(typeof tabs)[number]['id']>().toEqualTypeOf<'first' | 'middle' | 'last'>();
  });

  it('defineTabs throws on a duplicate id', () => {
    expect(() => defineTabs([tab('runs', 0), tab('state', 1), tab('runs', 2)])).toThrow(/"runs"/);
  });

  it('tabById finds a registered tab', () => {
    expect(tabById('signals').id).toBe('signals');
  });

  it('tabById falls back to the first tab for an unknown id', () => {
    expect(tabById('nope')).toBe(TABS[0]);
  });

  it('tabPanelId keeps the agui-tabpanel- prefix', () => {
    expect(TABS.map((t) => tabPanelId(t.id))).toEqual(CONTRACT.map((id) => `agui-tabpanel-${id}`));
  });
});
