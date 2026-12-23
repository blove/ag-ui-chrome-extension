import type { JSX } from 'preact';
import { useRef } from 'preact/hooks';
import type { TabId } from '../model/panel-types';
import type { PanelStore } from '../model/store';
import { selectTab } from '../model/store';
import { usePanelState } from '../model/use-panel-state';
import { tabById, tabPanelId, TABS } from '../tabs/registry';

export interface TabStripProps {
  store: PanelStore;
}

export function TabStrip({ store }: TabStripProps): JSX.Element {
  // Resolved as `App` resolves it, so the strip marks the tab whose body is showing.
  const selectedId = tabById(usePanelState(store).tab).id;
  const buttons = useRef<Array<HTMLButtonElement | null>>([]);

  function select(tab: TabId): void {
    store.update((s) => selectTab(s, tab));
  }

  // Arrow-key movement is what makes `tablist` a single tab stop rather than one per tab.
  function onKeyDown(e: JSX.TargetedKeyboardEvent<HTMLDivElement>): void {
    const current = TABS.findIndex((t) => t.id === selectedId);
    let next = -1;
    if (e.key === 'ArrowRight') next = (current + 1) % TABS.length;
    else if (e.key === 'ArrowLeft') next = (current - 1 + TABS.length) % TABS.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = TABS.length - 1;
    if (next < 0) return;
    const tab = TABS[next];
    if (tab === undefined) return;
    e.preventDefault();
    select(tab.id);
    buttons.current[next]?.focus();
  }

  return (
    <div class="agui-tabs" role="tablist" aria-label="Panel sections" onKeyDown={onKeyDown}>
      {TABS.map((tab, i) => {
        const selected = selectedId === tab.id;
        return (
          <button
            key={tab.id}
            type="button"
            role="tab"
            id={`agui-tab-${tab.id}`}
            class="agui-tabs__tab"
            aria-selected={selected}
            aria-controls={tabPanelId(tab.id)}
            tabIndex={selected ? 0 : -1}
            ref={(el) => {
              buttons.current[i] = el;
            }}
            onClick={() => select(tab.id)}
          >
            {tab.label}
          </button>
        );
      })}
    </div>
  );
}
