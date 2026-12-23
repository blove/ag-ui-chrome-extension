import { describe, expect, it } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/preact';
import { initialPanelState, type TabId } from '../model/panel-types';
import { createPanelStore, selectTab } from '../model/store';
import { TABS } from '../tabs/registry';
import { TabStrip } from './tab-strip';

describe('TabStrip', () => {
  it('renders the eight tabs in order as real tabs', () => {
    const store = createPanelStore(initialPanelState());
    render(<TabStrip store={store} />);

    expect(screen.getByRole('tablist', { name: 'Panel sections' })).toBeTruthy();
    expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual([
      'Timeline',
      'Runs',
      'State',
      'Messages',
      'UI',
      'Signals',
      'Simulate',
      'Session',
    ]);
  });

  it('marks only the current tab as selected', () => {
    const store = createPanelStore(initialPanelState());
    render(<TabStrip store={store} />);

    expect(screen.getByRole('tab', { name: 'Timeline', selected: true })).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'Session' }).getAttribute('aria-selected')).toBe('false');
  });

  it('selects a tab through the store', () => {
    const store = createPanelStore(initialPanelState());
    render(<TabStrip store={store} />);

    fireEvent.click(screen.getByRole('tab', { name: 'Session' }));

    expect(store.get().tab).toBe('session');
    expect(screen.getByRole('tab', { name: 'Session', selected: true })).toBeTruthy();
  });

  it('selects Runs, State and Messages when clicked', () => {
    const store = createPanelStore(initialPanelState());
    render(<TabStrip store={store} />);

    for (const [label, id] of [
      ['Runs', 'runs'],
      ['State', 'state'],
      ['Messages', 'messages'],
    ] as const) {
      const tab = screen.getByRole('tab', { name: label });
      expect(tab.hasAttribute('disabled')).toBe(false);
      fireEvent.click(tab);
      expect(store.get().tab).toBe(id);
    }
  });

  it('points each tab at the panel it controls', () => {
    const store = createPanelStore(initialPanelState());
    render(<TabStrip store={store} />);

    expect(screen.getByRole('tab', { name: 'State' }).getAttribute('aria-controls')).toBe(
      'agui-tabpanel-state',
    );
  });

  it('roves the tab stop so the strip is a single stop in the tab order', () => {
    const store = createPanelStore({ ...initialPanelState(), tab: 'messages' });
    render(<TabStrip store={store} />);

    expect(screen.getByRole('tab', { name: 'Messages' }).getAttribute('tabindex')).toBe('0');
    expect(screen.getByRole('tab', { name: 'Timeline' }).getAttribute('tabindex')).toBe('-1');
  });

  it('moves between tabs with the arrow keys, wrapping at the ends', () => {
    const store = createPanelStore(initialPanelState());
    render(<TabStrip store={store} />);
    const strip = screen.getByRole('tablist');

    fireEvent.keyDown(strip, { key: 'ArrowRight' });
    expect(store.get().tab).toBe('runs');

    fireEvent.keyDown(strip, { key: 'ArrowLeft' });
    expect(store.get().tab).toBe('timeline');

    fireEvent.keyDown(strip, { key: 'ArrowLeft' });
    expect(store.get().tab).toBe('session');

    fireEvent.keyDown(strip, { key: 'Home' });
    expect(store.get().tab).toBe('timeline');

    fireEvent.keyDown(strip, { key: 'End' });
    expect(store.get().tab).toBe('session');
    expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'Session' }));
  });

  it('ArrowRight on the last tab selects the first', () => {
    const last = TABS.at(-1)!;
    const store = createPanelStore({ ...initialPanelState(), tab: last.id });
    render(<TabStrip store={store} />);

    fireEvent.keyDown(screen.getByRole('tablist'), { key: 'ArrowRight' });

    expect(store.get().tab).toBe(TABS[0].id);
    expect(document.activeElement).toBe(screen.getByRole('tab', { name: TABS[0].label }));
  });

  it('End selects the last registered tab', () => {
    const last = TABS.at(-1)!;
    const store = createPanelStore(initialPanelState());
    render(<TabStrip store={store} />);

    fireEvent.keyDown(screen.getByRole('tablist'), { key: 'End' });

    expect(store.get().tab).toBe(last.id);
    expect(document.activeElement).toBe(screen.getByRole('tab', { name: last.label }));
  });

  /** With no tab selected the roving tab stop is nowhere, and the keyboard cannot reach the strip. */
  it('marks the first tab when the selected id is not registered', () => {
    const store = createPanelStore({ ...initialPanelState(), tab: 'retired' as TabId });
    render(<TabStrip store={store} />);

    const first = screen.getByRole('tab', { selected: true });
    expect(first.textContent).toBe(TABS[0].label);
    expect(first.getAttribute('tabindex')).toBe('0');
  });

  it('follows a tab change made elsewhere in the panel', () => {
    const store = createPanelStore(initialPanelState());
    render(<TabStrip store={store} />);

    act(() => {
      store.update((s) => selectTab(s, 'runs'));
    });

    expect(screen.getByRole('tab', { name: 'Runs', selected: true })).toBeTruthy();
  });
});
