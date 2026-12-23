/**
 * A2UI 1.0, read as Threadplane reads it.
 *
 * WHERE THE EXPECTATIONS COME FROM. Every message below was run through a build of Threadplane at
 * 4690ae613: `createA2uiMessageReader()` from `@threadplane/content/a2ui`
 * (`libs/content/src/a2ui/message-reader.ts`), which is what both of its chats read an A2UI message
 * with, and `createPartialArgsBridge()` (`libs/angular/a2ui/src/partial-args-bridge.ts`) for the
 * streamed tool arguments. `rejects` names the error that build threw; the rules themselves are in
 * `libs/a2ui/src/v1/protocol.ts` (`decodeA2ui`) and the engine `libs/a2ui/src/v1/index.ts` wraps.
 */
import { describe, expect, it } from 'vitest';
import { aguiCapture, textRun } from '../../test/genui-capture';
import { A2UI_1_0_BASIC_CATALOG_ID as BASIC, THREADPLANE_BASIC_CATALOG_ID } from './catalog';
import { inspectGenui, type GenuiInspection } from './check';
import { A2UI_SENTINEL } from './extract';

const text = (id = 'root', extra: Record<string, unknown> = {}): Record<string, unknown> => ({ id, component: 'Text', text: 'hi', ...extra });
const create = (body: Record<string, unknown> = { catalogId: BASIC }, surfaceId = 's'): Record<string, unknown> => ({
  version: '1.0',
  createSurface: { surfaceId, ...body },
});
const update = (components: unknown = [text()], surfaceId = 's'): Record<string, unknown> => ({
  version: '1.0',
  updateComponents: { surfaceId, components },
});
const remove = { version: '1.0', deleteSurface: { surfaceId: 's' } };

/** One closed assistant message of these lines; a string is a line as it is. */
const say = (lines: readonly unknown[], end = '\n'): string =>
  `${A2UI_SENTINEL}\n${lines.map((line) => (typeof line === 'string' ? line : JSON.stringify(line))).join('\n')}${end}`;
const read = (lines: readonly unknown[], end?: string): GenuiInspection => inspectGenui(textRun([say(lines, end)]));

const shown = ({ surfaces }: GenuiInspection): unknown[] =>
  surfaces.map((surface) => [surface.id, surface.a2uiVersion, surface.root, [...surface.components.keys()]]);
const codes = ({ findings }: GenuiInspection): string[] => findings.map((finding) => `${finding.code}/${finding.basis}`);

describe('A2UI 1.0 messages Threadplane renders', () => {
  it.each<[string, unknown[], string[]]>([
    ['components inside createSurface', [create({ catalogId: BASIC, components: [text()] })], ['root']],
    ['components in an update', [create(), update()], ['root']],
    [
      'some of each',
      [create({ catalogId: BASIC, components: [{ id: 'root', component: 'Column', children: ['a'] }] }), update([text('a')])],
      ['root', 'a'],
    ],
    ['a catalog on the component, in 1.0’s spelling', [create({}), update([text('root', { '@catalogId': BASIC })])], ['root']],
    ['a catalog on the component, in the older spelling', [create({}), update([text('root', { catalogId: BASIC })])], ['root']],
    ['a surface created again after its deletion', [create(), update([text('old')]), remove, create(), update()], ['root']],
    ['a function response between envelopes', [create(), { version: '1.0', agentFunctionResponse: { functionCallId: '1', value: 1 } }, update()], ['root']],
  ])('%s', (_name, lines, components) => {
    for (const end of ['\n', '']) {
      const result = read(lines, end);
      expect(shown(result)).toEqual([['s', 'v1.0', 'root', components]]);
      expect(codes(result)).toEqual([]);
    }
  });

  it('holds back an unfinished last line while the message streams', () => {
    const message = say([create(), update()], '');
    const streaming = inspectGenui(
      aguiCapture([
        { type: 'RUN_STARTED', threadId: 't', runId: 'r1' },
        { type: 'TEXT_MESSAGE_START', messageId: 'm1', role: 'assistant' },
        { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm1', delta: message },
      ]),
    );
    expect(shown(streaming)).toEqual([['s', 'v1.0', undefined, []]]);
  });
});

describe('A2UI 1.0 messages Threadplane rejects', () => {
  it.each<{ name: string; lines: unknown[]; rejects: string; reason: RegExp }>([
    { name: 'a line that is not JSON', lines: [create(), update(), 'oops'], rejects: 'is not valid JSON', reason: /envelope 3: not JSON$/ },
    { name: 'a line that is not JSON, first', lines: ['oops', create(), update()], rejects: 'is not valid JSON', reason: /envelope 1: not JSON$/ },
    { name: 'an update before its surface', lines: [update()], rejects: 'INTEGRITY_ERROR: Surface not found', reason: /updateComponents for surface "s" has no createSurface before it/ },
    { name: 'an update before its surface, created later', lines: [update(), create()], rejects: 'INTEGRITY_ERROR: Surface not found', reason: /no createSurface before it/ },
    { name: 'an update after a deletion', lines: [create(), update(), remove, update()], rejects: 'INTEGRITY_ERROR: Surface not found', reason: /no createSurface before it/ },
    { name: 'a data update before its surface', lines: [{ version: '1.0', updateDataModel: { surfaceId: 's', value: {} } }], rejects: 'INTEGRITY_ERROR: Surface not found', reason: /updateDataModel for surface "s"/ },
    { name: 'no catalog anywhere', lines: [create({}), update()], rejects: 'CATALOG_NOT_FOUND', reason: /component "root" names no catalog, and neither does surface "s"/ },
    { name: 'no catalog anywhere, components inside createSurface', lines: [create({ components: [text()] })], rejects: 'CATALOG_NOT_FOUND', reason: /names no catalog/ },
    { name: 'a surface created twice', lines: [create(), update(), create()], rejects: 'INTEGRITY_ERROR: Surface s already exists', reason: /surface "s" already exists/ },
    { name: 'one id twice in an update', lines: [create(), update([text(), text()])], rejects: 'INTEGRITY_ERROR: Duplicate component ID', reason: /component id "root" is sent twice/ },
    { name: 'a component without an id', lines: [create(), update([text(), { component: 'Text' }])], rejects: 'Invalid A2UI 1.0 frame', reason: /component 2 has no valid id or type/ },
    { name: 'a component id that is no identifier', lines: [create(), update([text(), text('a-b')])], rejects: 'Invalid A2UI 1.0 frame', reason: /component 2 has no valid id or type/ },
    { name: 'an empty component list', lines: [create(), update([])], rejects: 'Invalid A2UI 1.0 frame', reason: /components is not a list with something in it/ },
    { name: 'an envelope of another version', lines: [create(), { ...update(), version: 'v0.9' }], rejects: 'Invalid A2UI 1.0 frame', reason: /envelope 2: not version 1\.0$/ },
    { name: 'two operations in one envelope', lines: [{ ...create(), ...update() }], rejects: 'Invalid A2UI 1.0 frame', reason: /not one A2UI 1\.0 operation/ },
    { name: 'no surface id', lines: [create({ catalogId: BASIC }, '')], rejects: 'Empty A2UI surface ID', reason: /createSurface has no surfaceId/ },
  ])('$name', ({ lines, reason }) => {
    const result = read(lines);
    // Its chat shows "This interactive message is unavailable." for the whole message.
    expect(shown(result)).toEqual([]);
    expect(codes(result)).toEqual(['rejected_envelope/exact']);
    expect(result.findings[0]?.message).toMatch(reason);
    expect(result.findings[0]?.message).toMatch(/^Threadplane shows none of this A2UI 1\.0 message, because of envelope \d: /);
    expect(result.findings[0]?.runId).toBe('r1');
  });

  it('leaves alone a surface another message made', () => {
    const message = (id: string, content: string): Record<string, unknown>[] => [
      { type: 'TEXT_MESSAGE_START', messageId: id, role: 'assistant' },
      { type: 'TEXT_MESSAGE_CONTENT', messageId: id, delta: content },
      { type: 'TEXT_MESSAGE_END', messageId: id },
    ];
    const result = inspectGenui(
      aguiCapture([
        { type: 'RUN_STARTED', threadId: 't', runId: 'r1' },
        ...message('m1', say([create(), update()])),
        ...message('m2', say([update([text('late')])])),
      ]),
    );
    expect(shown(result)).toEqual([['s', 'v1.0', 'root', ['root']]]);
    expect(codes(result)).toEqual(['rejected_envelope/exact']);
  });
});

describe('A2UI 1.0 from the other sources', () => {
  const partial = (id: string, ...envelopes: unknown[]): Record<string, unknown> => ({
    type: 'CUSTOM',
    name: 'a2ui-partial',
    value: { tool_call_id: id, args_so_far: JSON.stringify({ envelopes }) },
  });
  const run = (...events: Record<string, unknown>[]): GenuiInspection =>
    inspectGenui(aguiCapture([{ type: 'RUN_STARTED', threadId: 't', runId: 'r1' }, ...events]));

  it('reads components inside createSurface from an a2ui-surface activity', () => {
    const operations = [create({ catalogId: BASIC, components: [text()] })];
    const result = run({ type: 'ACTIVITY_SNAPSHOT', messageId: 'a', activityType: 'a2ui-surface', content: { a2ui_operations: operations } });
    expect(shown(result)).toEqual([['s', 'v1.0', 'root', ['root']]]);
    expect(codes(result)).toEqual([]);
  });

  it('says nothing of what Threadplane would reject when another framework renders it', () => {
    const result = run({ type: 'ACTIVITY_SNAPSHOT', messageId: 'a', activityType: 'a2ui-surface', content: { a2ui_operations: [update([text(), text()])] } });
    expect(shown(result)).toEqual([['s', 'v1.0', 'root', ['root']]]);
    expect(result.findings.map((finding) => finding.message)).toEqual(['Component id "root" is sent twice in one update']);
  });

  it('applies streamed tool arguments, whether or not createSurface names a catalog', () => {
    for (const envelopes of [
      [create({ catalogId: BASIC, components: [text()] })],
      [create({}), update([text('root', { catalogId: BASIC })])],
    ]) {
      const result = run(partial('c', ...envelopes));
      expect(shown(result)).toEqual([['s', 'v1.0', 'root', ['root']]]);
      expect(codes(result)).toEqual([]);
    }
  });

  it('stops a call at the envelope its bridge refuses, and keeps what came before', () => {
    const result = run(partial('c', create(), update(), update([text('a'), text('a')]), update([text('b')])));
    expect(shown(result)).toEqual([['s', 'v1.0', 'root', ['root']]]);
    expect(codes(result)).toEqual(['rejected_envelope/exact']);
    expect(result.findings[0]?.message).toMatch(/^Threadplane ignores this call from envelope 3 on: /);
  });

  it('gives an update with no createSurface no surface, and no v0.9 catalog', () => {
    const result = run(partial('c', update()));
    expect(shown(result)).toEqual([]);
    expect(codes(result)).toEqual(['rejected_envelope/exact']);
  });

  it('lets one call update a surface an earlier call created: they share a store', () => {
    const result = run(partial('c1', create()), partial('c2', update()));
    expect(shown(result)).toEqual([['s', 'v1.0', 'root', ['root']]]);
    expect(codes(result)).toEqual([]);
  });
});

describe('catalog checks at 1.0', () => {
  it('judges a component only by the catalog it names, or its surface names', () => {
    const lines = [
      create({}),
      update([
        { id: 'root', component: 'Column', children: ['ours', 'typo'], '@catalogId': BASIC },
        { id: 'ours', component: 'Chart', '@catalogId': 'https://example.com/ours.json' },
        { id: 'typo', component: 'Txt', '@catalogId': BASIC },
      ]),
    ];
    const result = read(lines);
    expect(result.findings.map((finding) => [finding.code, finding.basis, finding.componentId])).toEqual([['unknown_component', 'inferred', 'typo']]);
  });
});

describe('A2UI versions this tab does not know', () => {
  const versioned = (version: unknown): unknown[] => [
    { version, createSurface: { surfaceId: 's' } },
    { version, updateComponents: { surfaceId: 's', components: [{ id: 'root', component: 'Mystery' }] } },
  ];

  it.each([['2.0'], ['v1.0'], ['1.0.0'], [1], [null], [{}]])('labels %j plain A2UI and checks no catalog', (version) => {
    const result = read(versioned(version));
    expect(shown(result)).toEqual([['s', undefined, 'root', ['root']]]);
    expect([...result.catalogs.values()]).toEqual([undefined]);
    expect(codes(result)).toEqual([]);
  });

  it('claims nothing of how Threadplane reads a line', () => {
    const result = read(['oops', ...versioned('2.0')], '');
    expect(shown(result)).toEqual([['s', undefined, 'root', ['root']]]);
    expect(result.findings.map((finding) => finding.message)).toEqual(['A line after the A2UI sentinel is not JSON']);
  });

  it('gives streamed arguments of an unknown version no v0.9 catalog', () => {
    const args = JSON.stringify({ envelopes: [versioned('2.0')[1]] });
    const result = inspectGenui(
      aguiCapture([
        { type: 'RUN_STARTED', threadId: 't', runId: 'r1' },
        { type: 'CUSTOM', name: 'a2ui-partial', value: { tool_call_id: 'c', args_so_far: args } },
      ]),
    );
    expect(result.surfaces.map((surface) => [surface.a2uiVersion, surface.catalogId])).toEqual([[undefined, undefined]]);
  });

  it('keeps the version its createSurface gave a surface', () => {
    const [created] = versioned('2.0');
    const result = read([created, { updateComponents: { surfaceId: 's', components: [text()] } }]);
    expect(result.surfaces[0]?.a2uiVersion).toBeUndefined();
  });

  it.each([[undefined], ['v0.9'], ['v0.9.1']])('still reads %j as v0.9', (version) => {
    const result = read(versioned(version));
    expect(result.surfaces[0]?.a2uiVersion).toBe('v0.9');
    expect([...result.catalogs.values()].map((catalog) => catalog?.catalogId)).toEqual([THREADPLANE_BASIC_CATALOG_ID]);
    expect(codes(result)).toEqual(['unknown_component/inferred']);
  });
});

describe('hostile 1.0 input', () => {
  it('reads 50,000 envelopes and 100,000 inline components in linear time', () => {
    const many = Array.from({ length: 100_000 }, (_, i) => text(i === 0 ? 'root' : `c${String(i)}`));
    const lines = [create({ catalogId: BASIC, components: many }), ...Array.from({ length: 50_000 }, (_, i) => update([text(`u${String(i)}`)]))];
    const capture = textRun([say(lines)]);
    const started = performance.now();
    const result = inspectGenui(capture);
    expect(performance.now() - started).toBeLessThan(5_000);
    expect(result.surfaces[0]?.components.size).toBe(150_000);
  });

  it('does not throw on odd shapes, or read an inherited name as an operation', () => {
    for (const line of ['null', '3', '[]', '{"version":"1.0"}', '{"version":"1.0","__proto__":{"createSurface":{"surfaceId":"s"}}}', '{"version":"1.0","createSurface":null}', '{"version":"1.0","constructor":{"surfaceId":"s"}}']) {
      const result = read([create(), line]);
      expect(shown(result)).toEqual([]);
      expect(codes(result)).toEqual(['rejected_envelope/exact']);
    }
  });
});
