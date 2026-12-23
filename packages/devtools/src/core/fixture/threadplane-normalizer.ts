/**
 * TypeScript embedded in every generated Threadplane spec (T1). `MockAgentTransport` replays the
 * events Threadplane's own transport yields, not raw SSE frames, and the function that maps one
 * to the other (`normalizeSdkEvent`) is not exported. So the spec carries its own version and
 * keeps the frames exactly as captured. A test compares it with the published package's.
 */
export const TO_STREAM_EVENT_SOURCE = `/** The event Threadplane's own transport makes of a frame. That mapping is not exported. */
function toStreamEvent({ event, data }: CapturedFrame): StreamEvent {
  const type = event as StreamEvent['type'];
  const [name = '', ...namespace] = event.split('|');
  if (name === 'messages' && Array.isArray(data) && data.length === 2 && isRecord(data[1])) {
    return { type, namespace, messages: [data[0]], messageMetadata: data[1], data };
  }
  if ((name === 'messages' || name.startsWith('messages/')) && Array.isArray(data)) {
    return { type, namespace, messages: data, data };
  }
  return { ...(isRecord(data) ? data : {}), type, namespace, data };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
`;

/** One captured LangGraph SSE frame: its `event:` name and parsed payload. */
export interface ThreadplaneFrame {
  readonly event: string;
  readonly data: unknown;
}

/**
 * The frame an exported event line stands for. A frame without an `event:` field is SSE's
 * default event, `message`.
 */
export function frameOf(line: { readonly sseEvent?: string; readonly event: unknown }): ThreadplaneFrame {
  return { event: line.sseEvent ?? 'message', data: line.event };
}
