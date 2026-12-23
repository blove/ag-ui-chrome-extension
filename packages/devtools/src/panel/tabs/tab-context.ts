/**
 * What a panel tab is, and what `App` hands it.
 *
 * Types only. The tab modules need these and the registry imports the tab modules, so a value here
 * — or a tab module importing one from `registry.ts` — would start a runtime import cycle.
 */
import type { JSX } from 'preact';
import type { LiveCapture } from '../capture/use-live-capture';
import type { LoadedCapture } from '../import/load-jsonl';
import type { PanelState } from '../model/panel-types';
import type { PanelStore } from '../model/store';

/**
 * The part of a tab that is plain data.
 *
 * Kept apart from `TabDescriptor`, and free of functions, because this is the shape an inspected
 * page could one day send to declare a tab of its own: whatever goes here has to survive
 * `postMessage`.
 */
export interface TabDeclaration {
  /**
   * Reaches the DOM as `agui-tab-<id>`, which the gate scripts select tabs by, and as
   * `agui-tabpanel-<id>`.
   */
  readonly id: string;
  readonly label: string;
  /** Position in the strip, lowest first. Listing order in the registry does not matter. */
  readonly order: number;
}

/** Everything `App` offers a tab. Each tab passes on only what its component takes. */
export interface TabContext {
  readonly store: PanelStore;
  /** Commit a decoded capture, retaining its text so Expand chunks can rebuild from it. */
  readonly onLoaded: (loaded: LoadedCapture, filename: string, text: string) => void;
  readonly onSetDeveloperMode: LiveCapture['setDeveloperMode'];
  /** Absent unless capture is on and the worker is connected; Simulate disables Arm without it. */
  readonly onArm?: LiveCapture['arm'];
  readonly onDisarm?: LiveCapture['disarm'];
}

/** A built-in tab: the declaration, plus how this panel draws it. */
export interface TabDescriptor extends TabDeclaration {
  readonly render: (ctx: TabContext) => JSX.Element;
  /** Drawn in place of `render` while it returns an element. */
  readonly emptyState?: (state: PanelState, ctx: TabContext) => JSX.Element | null;
}
