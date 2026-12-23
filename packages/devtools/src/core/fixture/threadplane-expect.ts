import type { ThreadplaneFrame } from './threadplane-normalizer';

/**
 * What a Threadplane session shows after replaying a capture (T4). A field is present only when
 * the frames state it outright. An absent field means "make no assertion", never "assert it is
 * absent": a generated test that fails before anyone has edited it is worse than a shorter one.
 */
export interface ThreadplaneExpectations {
  /** What `submit()` resolves with once the stream closes. */
  readonly outcome?: 'success' | 'paused' | 'error' | 'interrupted';
  /** The run's last assistant message, by id, and its whole text. */
  readonly answer?: { readonly id: string; readonly text: string };
  /** Tools the final state says were called. Others may be shown beside them. */
  readonly toolCallNames?: readonly string[];
}

type Json = Record<string, unknown>;

/**
 * Read the expectations off the frames. This is deliberately not a model of Threadplane's stream
 * projection: an earlier version ported it line by line, and was wrong as soon as Threadplane
 * rewrote it. `verify:threadplane` runs generated specs against the published package.
 *
 * Only root frames count. A child graph's frames (`values|research:1`) reach its own subagent.
 */
export function expectationsFor(frames: readonly ThreadplaneFrame[]): ThreadplaneExpectations {
  const root = frames.filter((frame) => !frame.event.includes('|'));
  // The backend reported the failure, and the session reads nothing after it.
  if (root.some((frame) => frame.event === 'error')) return { outcome: 'error' };
  // Other stream modes can end or pause a run too. The extension does not claim to follow them.
  if (root.some((frame) => ['checkpoints', 'messages/complete', 'interrupt', 'interrupts'].includes(frame.event))) return {};

  const lastValues = root.findLastIndex((frame) => frame.event === 'values');
  const state = root[lastValues]?.data;
  if (lastValues >= 0 && !isRecord(state)) return {};
  const messages = isRecord(state) && Array.isArray(state['messages']) ? state['messages'].filter(isRecord) : [];
  const streamedAfter = root.slice(lastValues + 1).filter((frame) => isMessagesEvent(frame.event));
  if (hasEditedToolCall(root)) return {};

  if (root.some(pauses)) {
    return streamedAfter.length === 0 ? { outcome: 'paused', ...stateExpectations(messages) } : { outcome: 'paused' };
  }
  if (streamedAfter.length === 0) {
    return lastValues >= 0 ? { outcome: 'success', ...stateExpectations(messages) } : { outcome: 'interrupted' };
  }
  // The stream was cut off in the middle of a new message: no final state ever confirmed it.
  const partial = partialMessage(streamedAfter);
  if (partial === undefined || mentions(root.slice(0, lastValues + 1), partial.id)) return {};
  const claimable = partial.text !== '' && !root.slice(0, lastValues + 1).some(isOpenAiChunk);
  return { outcome: 'interrupted', ...(claimable ? { answer: partial } : {}) };
}

/** What the final state's transcript says. */
function stateExpectations(messages: readonly Json[]): Pick<ThreadplaneExpectations, 'answer' | 'toolCallNames'> {
  const assistants = messages.filter(isAssistant);
  const last = assistants.at(-1);
  const id = last?.['id'];
  const text = textOf(last?.['content']);
  const unique = messages.filter((message) => message['id'] === id).length === 1;
  const names = assistants.flatMap(toolCallsOf).map((call) => call.name);
  return {
    ...(typeof id === 'string' && unique && text ? { answer: { id, text } } : {}),
    ...(names.length > 0 ? { toolCallNames: [...new Set(names)] } : {}),
  };
}

/** The one message `frames` stream token by token, or undefined when they hold anything else. */
function partialMessage(frames: readonly ThreadplaneFrame[]): { id: string; text: string } | undefined {
  let id: string | undefined;
  let text = '';
  for (const { event, data } of frames) {
    if (event !== 'messages' || !Array.isArray(data) || data.length !== 2 || !isRecord(data[1])) return undefined;
    const chunk: unknown = data[0];
    if (!isRecord(chunk) || chunk['type'] !== 'AIMessageChunk' || typeof chunk['id'] !== 'string') return undefined;
    const part = textOf(chunk['content']);
    if (part === undefined || (id !== undefined && id !== chunk['id'])) return undefined;
    id = chunk['id'];
    text += part;
  }
  return id === undefined ? undefined : { id, text };
}

/**
 * A chunk of an OpenAI response. LangChain can stream one response under two message ids, and
 * Threadplane shows it under the first, so after one of these a later id may not be shown at all.
 */
function isOpenAiChunk({ event, data }: ThreadplaneFrame): boolean {
  if (!isMessagesEvent(event) || !Array.isArray(data)) return false;
  return data.some((chunk) => isRecord(chunk) && isRecord(chunk['response_metadata']) && chunk['response_metadata']['model_provider'] === 'openai');
}

/** Whether a frame's state or update reports an interrupt. An empty list is a static breakpoint. */
function pauses({ event, data }: ThreadplaneFrame): boolean {
  if ((event !== 'values' && event !== 'updates') || !isRecord(data)) return false;
  const interrupts = data['__interrupt__'];
  return Array.isArray(interrupts) && interrupts.every(isRecord);
}

/** Whether two states disagree about one tool call, which a session reports as a conflict. */
function hasEditedToolCall(frames: readonly ThreadplaneFrame[]): boolean {
  const seen = new Map<string, string>();
  for (const { event, data } of frames) {
    if (event !== 'values' || !isRecord(data) || !Array.isArray(data['messages'])) continue;
    for (const call of data['messages'].filter(isRecord).filter(isAssistant).flatMap(toolCallsOf)) {
      const known = seen.get(call.id);
      if (known !== undefined && known !== call.source) return true;
      seen.set(call.id, call.source);
    }
  }
  return false;
}

function toolCallsOf(message: Json): { id: string; name: string; source: string }[] {
  const calls = Array.isArray(message['tool_calls']) ? message['tool_calls'].filter(isRecord) : [];
  return calls.flatMap(({ id, name, args }) =>
    typeof id === 'string' && typeof name === 'string' ? [{ id, name, source: JSON.stringify([name, args]) }] : [],
  );
}

/** Whether any frame carries a message with this id. */
function mentions(frames: readonly ThreadplaneFrame[], id: string): boolean {
  return frames.some(({ event, data }) => {
    const messages = isMessagesEvent(event) ? data : isRecord(data) ? data['messages'] : undefined;
    return Array.isArray(messages) && messages.some((message) => isRecord(message) && message['id'] === id);
  });
}

function isMessagesEvent(event: string): boolean {
  return event === 'messages' || event.startsWith('messages/');
}

/** A whole assistant message, as graph state holds it. `AIMessageChunk` is a fragment. */
function isAssistant(message: Json): boolean {
  return ['ai', 'AIMessage', 'assistant'].includes(String(message['type'] ?? message['role']));
}

/** A message's text, or undefined when its content is a shape this reader does not know. */
function textOf(content: unknown): string | undefined {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return undefined;
  let text = '';
  for (const block of content as unknown[]) {
    if (typeof block === 'string') text += block;
    else if (!isRecord(block)) return undefined;
    else if (block['type'] === 'text' && typeof block['text'] === 'string') text += block['text'];
    else if (!['reasoning', 'thinking', 'tool_use', 'function_call'].includes(String(block['type']))) return undefined;
  }
  return text;
}

function isRecord(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
