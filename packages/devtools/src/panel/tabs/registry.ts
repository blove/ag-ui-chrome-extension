/**
 * Every panel tab, in one place.
 *
 * The strip, its keyboard movement and the panel bodies all derive from `TABS`. A new tab needs:
 *
 * 1. a module exporting its descriptor;
 * 2. an entry in `TABS` below;
 * 3. its id in the `TabId` union in `model/panel-types.ts`;
 * 4. its place in the two tests that spell out the strip: its id in `CONTRACT` in `registry.test.ts`,
 *    and its label in `shell/tab-strip.test.tsx`.
 *
 * The typecheck fails while 2 and 3 disagree, and those tests fail without 4.
 *
 * Tab modules and the store may import only types from here; a value would start a runtime cycle.
 */
import type { TabId } from '../model/panel-types';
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
 * The result keeps each tab's literal type, so the registered ids can be compared with `TabId`, but
 * not its position: sorting moves the entries, so a tuple type would name the wrong tab at an index.
 * It is non-empty because `tabById` needs a first tab to fall back to.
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
