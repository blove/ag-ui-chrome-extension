import type { JSX } from 'preact';
import { useState } from 'preact/hooks';
import { useIsNarrow } from '../../common/layout';
import { DropZone } from '../../import/drop-zone';
import type { PanelState } from '../../model/panel-types';
import type { PanelStore } from '../../model/store';
import type { TabContext, TabDescriptor } from '../tab-context';
import { EventDetail } from './event-detail';
import { EventList } from './event-list';
import { Waterfall } from './waterfall';

export interface TimelineProps {
  store: PanelStore;
}

export function Timeline({ store }: TimelineProps): JSX.Element {
  // P4 and open question 1 share one answer: below `NARROW_BREAKPOINT_PX` the detail pane stacks
  // under the list and the waterfall collapses to a single line. The breakpoint is applied in JS
  // rather than a media query so `NARROW_BREAKPOINT_PX` stays the single definition of it.
  const narrow = useIsNarrow();

  /*
   * The cross-pane locate channel (P7).
   *
   * `selectedSeq` says *which* event to show; it cannot say *again*. Clicking the same waterfall
   * bar a second time — after the user has scrolled the list somewhere else — writes the same
   * seq, so `VirtualList`, which deliberately refuses to re-scroll for an index it has already
   * served, would leave the list where it was. Timeline owns the nonce because it is the only
   * component that sees both ends: the waterfall knows a click happened, the list knows where
   * that seq lives. A counter rather than a key on `EventList` — keying would remount the list,
   * throwing away its scroll position, its focus and its whole rendered window.
   */
  const [locateNonce, setLocateNonce] = useState(0);

  return (
    <div class="agui-timeline" data-layout={narrow ? 'stacked' : 'split'}>
      <Waterfall
        store={store}
        collapsed={narrow}
        onLocate={() => {
          setLocateNonce((prev) => prev + 1);
        }}
      />
      <div class="agui-timeline__body">
        <EventList store={store} locateNonce={locateNonce} />
        <EventDetail store={store} />
      </div>
    </div>
  );
}

export const timelineTab = {
  id: 'timeline',
  label: 'Timeline',
  order: 0,
  emptyState: (state: PanelState, { store, onLoaded }: TabContext): JSX.Element | null =>
    state.records.length === 0 ? (
      <section class="agui-empty" aria-label="No capture loaded">
        <h2 class="agui-empty__title">Nothing to inspect yet</h2>
        <p class="agui-empty__detail">
          Import a <code>.agui.jsonl</code> capture to inspect a stream. Requirements §10 makes
          this file the shareable bug report: it loads read-only with every tab working.
        </p>
        <DropZone store={store} onLoaded={onLoaded} />
      </section>
    ) : null,
  render: ({ store }: TabContext): JSX.Element => <Timeline store={store} />,
} as const satisfies TabDescriptor;
