/**
 * Every panel tab, in one place.
 *
 * The strip, its keyboard movement, the panel bodies and `TabId` all derive from `TABS`, so adding a
 * tab is one module exporting a descriptor and one entry here.
 *
 * `TabId` runs in a loop at the type level: the tab modules take a `PanelState`, whose `tab` is a
 * `TabId`, which comes from the tab modules. Each descriptor annotates `render` and `emptyState` so
 * that reading its id never waits on inferring what the tab draws. At run time there must be no loop:
 * tab modules and the store may import only types from here.
 *
 * The `chrome` reference is for the harness. It imports `panel-types`, whose `TabId` now brings the
 * whole panel into its typecheck, and its tsconfig loads only Node's types.
 */
/// <reference types="chrome" />
import { simulateTab } from '../simulate/simulate';
import { messagesTab } from './messages/messages';
import { runsTab } from './runs/runs';
import { sessionTab } from './session/session';
import { signalsTab } from './signals/signals';
import { stateTab } from './state/state';
import type { TabDescriptor } from './tab-context';
import { timelineTab } from './timeline/timeline';
import { uiTab } from './ui/ui';

/**
 * Check and order a set of tabs.
 *
 * The result keeps each tab's literal type, which is what makes `TabId` a union rather than
 * `string`, but not its position: sorting moves the entries, so a tuple type would name the wrong
 * tab at an index. It is non-empty because `tabById` needs a first tab to fall back to.
 *
 * Throws on a repeated id. Two tabs sharing one would share DOM ids, and `tabById` would only ever
 * reach the first.
 */
export function defineTabs<const T extends readonly [TabDescriptor, ...TabDescriptor[]]>(
  tabs: T,
): readonly [T[number], ...T[number][]] {
  const seen = new Set<string>();
  for (const { id } of tabs) {
    if (seen.has(id)) throw new Error(`Two panel tabs are registered with the id "${id}".`);
    seen.add(id);
  }
  // `sort` returns a plain array; it has the same entries as `tabs`, so it is still non-empty.
  return [...tabs].sort((a, b) => a.order - b.order) as [T[number], ...T[number][]];
}

/** The tabs of requirements §9, plus UI (§14.5), Signals (§14.3) and Simulate (§14.4). */
export const TABS = defineTabs([
  timelineTab,
  runsTab,
  stateTab,
  messagesTab,
  uiTab,
  signalsTab,
  simulateTab,
  sessionTab,
]);

export type TabId = (typeof TABS)[number]['id'];

/** A descriptor known to be in `TABS`. */
export type RegisteredTab = TabDescriptor & { readonly id: TabId };

/** The tab with this id, or the first tab: a stale id must open the panel somewhere, not on a blank body. */
export function tabById(id: string): RegisteredTab {
  return TABS.find((tab) => tab.id === id) ?? TABS[0];
}

/** The id of the panel a tab controls. `App` must put this on the rendered tab panel. */
export function tabPanelId(tab: TabId): string {
  return `agui-tabpanel-${tab}`;
}
