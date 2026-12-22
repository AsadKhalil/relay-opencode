import { test } from 'node:test';
import assert from 'node:assert/strict';
import { route, sizesFor, candidates, described, linesFor, checksStatus, modeLabel, reviewRules, REVIEW_RULES_KEY, UNSURE_BELOW, LINE_UNSURE_BELOW, MAX_LINES, brief, safeHead, type LineAnswer } from '../src/router.js';
import type { Mode } from '../src/relay-store.js';

const m = (id: string, input = ['text'], extra = {}) => ({ providerID: 'p', id, enabled: true, status: 'active', variants: ['high'], capabilities: { input }, limit: { context: 1000 }, ...extra });
const models = [m('plan'), m('exec'), m('review'), m('deep'), m('eyes', ['text', 'image']), m('big', ['text'], { limit: { context: 100000 } })];
const pick = (id: string, variant: string | null = null) => ({ providerID: 'p', id, variant });
const entry = (id: string, useFor = '', variant: string | null = null) => ({ ...pick(id, variant), useFor });
const settings = { modes: { plan: [entry('plan')], execute: [entry('exec', '', 'high')], review: [entry('review')] } };
const withPlan = (...plan: ReturnType<typeof entry>[]) => ({ modes: { ...settings.modes, plan } });
const three = withPlan(entry('plan', 'short questions'), entry('deep', 'hard design'), entry('eyes', 'screens and layout'));
const nothing = { needsImage: false, tokens: 0 };
const sure = (mode: Mode, confidence = 0.9, lines: Partial<Record<Mode, LineAnswer>> = {}) => ({ kind: 'answer', mode, confidence, lines, ms: 5, costUsd: null }) as const;

test('each mode gets its agent, and a mode with one model gets that model', () => {
  assert.deepEqual(route(sure('execute'), settings, models, nothing, null), { switch: true, mode: 'execute', agent: 'build', model: pick('exec', 'high'), fit: null, note: null });
  assert.deepEqual(route(sure('plan'), settings, models, nothing, null), { switch: true, mode: 'plan', agent: 'plan', model: pick('plan'), fit: null, note: null });
  assert.deepEqual(route(sure('review'), settings, models, nothing, null), { switch: true, mode: 'review', agent: 'plan', model: pick('review'), fit: null, note: null });
  assert.deepEqual([modeLabel('plan'), modeLabel('execute'), modeLabel('review')], ['Plan', 'Execute', 'Review']);
});

test('with the switch on, an unsure answer leaves the chat as it is', () => {
  assert.deepEqual(route(sure('execute', 0.59), settings, models, nothing, null, 'stay'), { switch: false, mode: null, note: 'not sure, so the chat stays as it is' });
  assert.equal((route(sure('execute', 0.6), settings, models, nothing, null, 'stay') as { agent: string }).agent, 'build', '0.6 itself is sure');
  assert.deepEqual(route(sure('execute', 0.59), settings, models, nothing, null, 'plan'), route(sure('execute', 0.59), settings, models, nothing, null), '/relay keeps its own rule');
});

test('confidence below 0.6 gives Plan, and 0.6 itself does not', () => {
  assert.equal(UNSURE_BELOW, 0.6);
  assert.deepEqual(route(sure('execute', 0.59), settings, models, nothing, null), { switch: true, mode: 'plan', agent: 'plan', model: pick('plan'), fit: null, note: 'not sure, so Plan' });
  assert.equal((route(sure('execute', 0.6), settings, models, nothing, null) as { agent: string }).agent, 'build');
});

test('no answer gives no switch, with the reason', () => {
  assert.deepEqual(route({ kind: 'none', reason: 'no decider chosen', ms: 0 }, settings, models, nothing, null), { switch: false, mode: null, note: 'no decider chosen' });
});

test('with no lines written, the first usable model in the list wins', () => {
  const list = [entry('gone'), entry('off'), entry('old'), entry('exec', '', 'ultra'), entry('exec', '', 'high'), entry('deep')];
  const offeredNow = [...models, m('off', ['text'], { enabled: false }), m('old', ['text'], { status: 'deprecated' })];
  assert.deepEqual(route(sure('execute'), { modes: { ...settings.modes, execute: list } }, offeredNow, nothing, pick('other')), { switch: true, mode: 'execute', agent: 'build', model: pick('exec', 'high'), fit: null, note: null });
});

test('a picture needs a model that takes pictures', () => {
  const picture = { needsImage: true, tokens: 0 };
  assert.deepEqual(route(sure('execute'), settings, models, picture, null), { switch: false, mode: 'execute', note: 'no chosen Execute model takes pictures' });
  const both = { modes: { ...settings.modes, execute: [entry('exec', '', 'high'), entry('eyes')] } };
  assert.deepEqual((route(sure('execute'), both, models, picture, null) as { model: unknown }).model, pick('eyes'));
});

test('attached files must fit the model, and a model with no known size is kept', () => {
  const files = { needsImage: false, tokens: 1001 };
  assert.deepEqual(route(sure('execute'), settings, models, files, null), { switch: false, mode: 'execute', note: 'the attached files are too big for every chosen Execute model' });
  assert.equal((route(sure('execute'), settings, models, { needsImage: false, tokens: 1000 }, null) as { switch: boolean }).switch, true, 'exactly full still fits');
  const both = { modes: { ...settings.modes, execute: [entry('exec', '', 'high'), entry('big')] } };
  assert.deepEqual((route(sure('execute'), both, models, files, null) as { model: unknown }).model, pick('big'));
  const unknown = [m('exec', ['text'], { limit: { context: 0 } })];
  assert.deepEqual((route(sure('execute'), settings, unknown, files, null) as { model: unknown }).model, pick('exec', 'high'));
});

test('an empty list, or a list with nothing on offer, gives no switch', () => {
  assert.deepEqual(route(sure('review'), { modes: { ...settings.modes, review: [] } }, models, nothing, null), { switch: false, mode: 'review', note: 'no model chosen for Review' });
  assert.deepEqual(route(sure('review'), { modes: { ...settings.modes, review: [entry('gone')] } }, models, nothing, null), { switch: false, mode: 'review', note: 'no chosen Review model is offered right now' });
  assert.deepEqual(route(sure('execute', 0.2), withPlan(), models, nothing, null), { switch: false, mode: 'plan', note: 'not sure, so Plan; no model chosen for Plan' });
});

test('the line the decider chose picks the model, from a confidence of 0.5', () => {
  assert.equal(LINE_UNSURE_BELOW, 0.5);
  assert.deepEqual(route(sure('plan', 0.9, { plan: { index: 1, confidence: 0.8 } }), three, models, nothing, pick('plan')), { switch: true, mode: 'plan', agent: 'plan', model: pick('deep'), fit: 0.8, note: null });
  assert.deepEqual(route(sure('plan', 0.9, { plan: { index: 2, confidence: 0.5 } }), three, models, nothing, null), { switch: true, mode: 'plan', agent: 'plan', model: pick('eyes'), fit: 0.5, note: null });
  assert.deepEqual((route(sure('plan', 0.9, { plan: { index: 2, confidence: 0.49 } }), three, models, nothing, null) as { model: unknown }).model, pick('plan'));
});

test('when no line fits, the first model of the list is used, whatever model the chat is on', () => {
  const noLine = sure('plan', 0.9, { plan: { index: null, confidence: 0.95 } });
  for (const current of [null, pick('eyes'), pick('other'), pick('eyes', 'high')])
    assert.deepEqual(route(noLine, three, models, nothing, current), { switch: true, mode: 'plan', agent: 'plan', model: pick('plan'), fit: null, note: 'no line fits clearly, so the first model is picked' });
  const weak = sure('plan', 0.9, { plan: { index: 1, confidence: 0.3 } });
  assert.equal((route(weak, three, models, nothing, pick('eyes')) as { note: string }).note, 'no line fits clearly, so the first model is picked');
});

test('a missing line answer, or one that names a line that is not there, falls back the same way', () => {
  for (const lines of [{}, { plan: { index: 3, confidence: 0.9 } }, { plan: { index: -1, confidence: 0.9 } }, { execute: { index: 1, confidence: 0.9 } }]) {
    for (const current of [pick('deep'), null])
      assert.deepEqual(route(sure('plan', 0.9, lines), three, models, nothing, current), { switch: true, mode: 'plan', agent: 'plan', model: pick('plan'), fit: null, note: 'no answer about the lines, so the first model is picked' });
  }
});

test('a mode the decider was not sure about uses the Plan line', () => {
  const answer = sure('execute', 0.4, { plan: { index: 1, confidence: 0.7 }, execute: { index: 0, confidence: 0.99 } });
  assert.deepEqual(route(answer, three, models, nothing, null), { switch: true, mode: 'plan', agent: 'plan', model: pick('deep'), fit: 0.7, note: 'not sure, so Plan' });
  assert.deepEqual((route(sure('execute', 0.4), three, models, nothing, null) as { note: string }).note, 'not sure, so Plan; no answer about the lines, so the first model is picked');
});

test('the lines count only the models that can be used now and have a line', () => {
  const list = [entry('gone', 'not offered'), entry('plan'), entry('deep', 'hard design'), entry('eyes', 'screens')];
  const { usable, note } = candidates('plan', list, models, nothing);
  assert.deepEqual([usable.map(item => item.id), note], [['plan', 'deep', 'eyes'], null]);
  assert.deepEqual(described(usable).map(item => item.id), ['deep', 'eyes']);
  assert.deepEqual(linesFor(withPlan(...list), models, nothing), { plan: ['hard design', 'screens'] });
  assert.deepEqual((route(sure('plan', 0.9, { plan: { index: 0, confidence: 0.9 } }), withPlan(...list), models, nothing, null) as { model: unknown }).model, pick('deep'));
  assert.deepEqual(candidates('plan', list, models, { needsImage: true, tokens: 0 }).usable.map(item => item.id), ['eyes']);
});

test('lines are asked about only where there is a choice to make, and at most eight', () => {
  assert.equal(MAX_LINES, 8);
  assert.deepEqual(linesFor(settings, models, nothing), {}, 'one model each');
  assert.deepEqual(linesFor(withPlan(entry('plan'), entry('deep')), models, nothing), {}, 'two models, no line');
  assert.deepEqual(linesFor(withPlan(entry('plan', 'only this one')), models, nothing), {}, 'a line, one model');
  assert.deepEqual(linesFor(withPlan(entry('plan'), entry('deep', 'hard design')), models, nothing), { plan: ['hard design'] });
  assert.deepEqual(linesFor(three, models, { needsImage: true, tokens: 0 }), {}, 'a picture leaves one model');
  const many = Array.from({ length: 10 }, (_, index) => entry(`m${index}`, `line ${index}`));
  const all = { modes: { plan: many, execute: many, review: many } }, offeredNow = many.map(item => m(item.id));
  assert.deepEqual(linesFor(all, offeredNow, nothing), { plan: many.slice(0, 8).map(item => item.useFor), execute: many.slice(0, 8).map(item => item.useFor), review: many.slice(0, 8).map(item => item.useFor) });
  assert.deepEqual((route(sure('plan', 0.9, { plan: { index: 7, confidence: 0.9 } }), all, offeredNow, nothing, null) as { model: unknown }).model, pick('m7'));
  assert.equal((route(sure('plan', 0.9, { plan: { index: 8, confidence: 0.9 } }), all, offeredNow, nothing, null) as { note: string }).note, 'no answer about the lines, so the first model is picked');
});

test('checks are routed only with a decider and a usable Review model', () => {
  const full = { ...settings, decider: pick('judge') };
  assert.deepEqual(checksStatus(full, models), { active: true, note: null });
  assert.deepEqual(checksStatus({ ...full, decider: null }, models), { active: false, note: 'no decider chosen' });
  assert.deepEqual(checksStatus({ ...full, modes: { ...full.modes, review: [] } }, models), { active: false, note: 'no model chosen for Review' });
  assert.deepEqual(checksStatus({ ...full, modes: { ...full.modes, review: [entry('gone')] } }, models), { active: false, note: 'no chosen Review model is offered right now' });
});

test('the review rules hold the four points', () => {
  for (const point of [/concrete evidence/, /verdict/, /earlier blocking findings/, /at most three checks/]) assert.match(reviewRules, point);
  assert.equal(REVIEW_RULES_KEY, 'relay-review-rules');
});

test('a cut text never ends inside a two-unit character', () => {
  assert.equal(safeHead('abcdef', 4), 'abcd');
  assert.equal(safeHead('abcdef', 10), 'abcdef');
  const emoji = `${'a'.repeat(3)}\u{1F600}`;   // the cut at 4 would otherwise fall inside the emoji
  assert.equal(safeHead(emoji, 4), 'aaa');
  assert.equal(safeHead(emoji, 5), emoji);
});

test('a failure\'s note is cut at 200 characters and never ends inside a two-unit character', () => {
  assert.equal(brief(new Error('boom')), 'boom');
  assert.equal(brief(new Error(`long\n${'x'.repeat(400)}`)), `long ${'x'.repeat(195)}`);
  const atTheCut = `${'x'.repeat(199)}\u{1F600}more`;
  assert.doesNotThrow(() => encodeURIComponent(brief(new Error(atTheCut))));
});

// The whole chat must fit the model. `exec` holds 1,000 tokens and `big` 100,000.
const two = { modes: { ...settings.modes, execute: [entry('exec', 'small changes'), entry('big', 'large changes')] } };
const sized = (tokens: number, files = 0) => ({ needsImage: false, tokens: files, chat: { tokens, answered: [] } });
const fits = (tokens: number, files = 0, current: ReturnType<typeof pick> | null = null) => candidates('execute', two.modes.execute, models, sized(tokens, files), current).usable.map(choice => choice.id);

test('a chat is moved only to a model it fits, with the room OpenCode keeps free before it compacts', () => {
  assert.deepEqual(fits(850), ['exec', 'big'], 'a small model keeps 15% free');
  assert.deepEqual(fits(851), ['big']);
  assert.deepEqual(fits(84_000), ['big'], 'a model of 32,000 tokens or more keeps at least 16,000 free');
  assert.deepEqual(candidates('execute', two.modes.execute, models, sized(84_001)), { usable: [], note: 'this chat is too long for every chosen Execute model' });
  assert.deepEqual(fits(80_000, 4001), [], 'the attached files come on top of the chat');
  assert.deepEqual(fits(84_001, 0, pick('big')), ['big'], 'the model the chat is on already holds it');
  assert.deepEqual(fits(84_001, 0, pick('big', 'high')), ['big'], 'whatever its effort');
  const unlisted = [m('exec', ['text'], { limit: { context: 0 } })];
  assert.deepEqual(candidates('execute', two.modes.execute, unlisted, sized(5_000_000)).usable.map(choice => choice.id), ['exec'], 'a model whose size is not listed is kept');
  for (const chat of [null, undefined]) assert.deepEqual(candidates('execute', two.modes.execute, models, { needsImage: false, tokens: 0, chat }).usable.map(choice => choice.id), ['exec', 'big'], 'a chat whose size is not known is not measured');
});

test('the lines asked about and the route use the same fit, so a line still points at its model', () => {
  const second = sure('execute', 0.9, { execute: { index: 1, confidence: 0.8 } });
  assert.deepEqual(linesFor(two, models, sized(851)), {}, 'one model left: nothing to ask');
  assert.deepEqual(linesFor(two, models, sized(851), pick('exec')), { execute: ['small changes', 'large changes'] });
  assert.deepEqual(route(second, two, models, sized(851), pick('exec')), { switch: true, mode: 'execute', agent: 'build', model: pick('big'), fit: 0.8, note: null });
  assert.deepEqual(route(second, two, models, sized(90_000), null), { switch: false, mode: 'execute', note: 'this chat is too long for every chosen Execute model' });
});

// Stay or go. Prices are those of the worked examples in docs/research/2026-11-17-relay-cost-and-model-choice.md (section 4.2 and Appendix B), in USD per million tokens.
const price = (input: string | null, output: string | null, read: string | null, write: string | null, steps: object[] = []) => ({ inputPerMillion: input, outputPerMillion: output, cacheReadPerMillion: read, cacheWritePerMillion: write, tiered: steps.length > 0, steps });
const wide = (id: string, cost?: object) => m(id, ['text'], { limit: { context: 1_000_000 }, ...(cost ? { cost } : {}) });
const priced = [
  wide('opus', price('4', '20', '0.2', '5')), wide('sonnet', price('2', '10', '0.1', '2.5')),
  wide('haiku', price('0.1', '0.5', '0.01', '0.125', [{ above: 100_000, inputPerMillion: '0.5', outputPerMillion: '2.5', cacheReadPerMillion: '0.05', cacheWritePerMillion: '0.625' }])),
  wide('flash', price('0.3', '1.2', '0.006', '0.3')), wide('zero', price('0', '0', '0', '0')), wide('bare'),
  wide('plain', price('2', '10', null, null)), wide('cheap', price('0.4', '2', null, null)),
];
type Extra = { agoMs?: number; answered?: object[]; past?: object[]; current?: ReturnType<typeof pick> | null; chat?: object | null; models?: object[] };
/** A chat of `tokens` on `from`, which answered a minute ago. The decider's line points at `to`, the second model of the Execute list. */
function move(from: string, to: string, tokens: number, extra: Extra = {}) {
  const chat = extra.chat === undefined ? { tokens, answered: [{ providerID: 'p', id: from, tokens, agoMs: extra.agoMs ?? 60_000 }, ...(extra.answered ?? [])] } : extra.chat;
  const lists = { modes: { ...settings.modes, execute: [entry(from, 'the usual work'), entry(to, 'small, clear changes')] } };
  return route(sure('execute', 0.9, { execute: { index: 1, confidence: 0.8 } }), lists, (extra.models ?? priced) as never, { needsImage: false, tokens: 0, chat, past: extra.past } as never, extra.current === undefined ? pick(from) : extra.current);
}
/** The priced models, with a cache time listed for all of them or for `ids` only. */
const lasting = (ms: number, ids?: string[]) => priced.map(model => !ids || ids.includes(model.id) ? { ...model, cacheMs: ms } : model);
const went = (result: ReturnType<typeof route>) => result.switch ? [result.model.id, result.note] : ['no switch', result.note];

test('a step down to a cheaper model happens only when it pays', () => {
  for (const [from, to, tokens, goes] of [
    ['sonnet', 'haiku', 20_000, true], ['sonnet', 'haiku', 60_000, true], ['sonnet', 'haiku', 95_000, true], ['sonnet', 'haiku', 101_000, false], ['sonnet', 'haiku', 150_000, false],
    ['opus', 'sonnet', 60_000, false], ['opus', 'flash', 35_000, true], ['opus', 'flash', 62_000, true],
  ] as const) assert.equal(went(move(from, to, tokens))[0], goes ? to : from, `${from} to ${to} at ${tokens} tokens`);
});

test("when a step down does not pay, the chat's model stays for this message, the mode still sets the agent, and the note says why", () => {
  assert.deepEqual(move('opus', 'sonnet', 60_000), { switch: true, mode: 'execute', agent: 'build', model: pick('opus'), fit: null,
    note: "moving this chat to p/sonnet would cost about $0.14 to read it again and save about $0.09 over 6 requests, so the chat's model stays" });
});

test("when no line fits and the first model is the cheaper one, the cost check can still keep the chat's model, and the note says both", () => {
  // Execute lists the cheaper model first; the chat is on the dearer one, which answered a minute ago, and no line fits.
  const lists = { modes: { ...settings.modes, execute: [entry('sonnet', 'small, clear changes'), entry('opus', 'the usual work')] } };
  const noLine = sure('execute', 0.9, { execute: { index: null, confidence: 0.95 } });
  const chat = (answered: object[]) => ({ needsImage: false, tokens: 0, chat: { tokens: 60_000, answered } }) as never;
  assert.deepEqual(went(route(noLine, lists, priced as never, chat([{ providerID: 'p', id: 'opus', tokens: 60_000, agoMs: 60_000 }]), pick('opus'))),
    ['opus', "no line fits clearly, so the first model is picked; moving this chat to p/sonnet would cost about $0.14 to read it again and save about $0.09 over 6 requests, so the chat's model stays"]);
  // With nothing held in a cache, the move costs nothing more, and the first model is used.
  assert.deepEqual(went(route(noLine, lists, priced as never, chat([]), pick('opus'))), ['sonnet', 'no line fits clearly, so the first model is picked']);
});

test('a saving that is more than the cost, but less than one and a half times it, is named as such in the note', () => {
  // Sonnet to Haiku above Haiku's price step at 100,000 tokens: $0.069 to read the chat again, $0.075 saved over 6 requests.
  assert.deepEqual(went(move('sonnet', 'haiku', 120_000)), ['sonnet', "moving this chat to p/haiku would cost about $0.07 to read it again and save about $0.08 over 6 requests, less than one and a half times that cost, so the chat's model stays"]);
});

test('what the picked model still holds of the chat is not read again', () => {
  const held = (agoMs: number, models?: object[]) => move('opus', 'sonnet', 100_000, { answered: [{ providerID: 'p', id: 'sonnet', tokens: 92_000, agoMs }], models });
  assert.equal(went(move('opus', 'sonnet', 100_000))[0], 'opus');
  assert.equal(went(held(120_000))[0], 'sonnet', 'all but 8,000 tokens are still in its cache');
  assert.equal(went(held(300_001))[0], 'opus', 'after five minutes its cache is gone');
  assert.equal(went(held(1_200_000, lasting(3_600_000, ['sonnet'])))[0], 'sonnet', 'with an hour listed for sonnet, twenty minutes is still in its cache');
});

test('the usual number of requests comes from the records of that line, once there are three', () => {
  const took = (requests: number, model = 'p/sonnet', mode = 'execute') => ({ mode, model, reply: { requests, fresh: 0, cached: 0, costUsd: null, seconds: null } });
  assert.equal(went(move('opus', 'sonnet', 36_000))[0], 'opus', 'six requests do not pay');
  assert.equal(went(move('opus', 'sonnet', 36_000, { past: [took(18), took(30), took(4)] }))[0], 'sonnet', 'the middle one of three, 18, pays');
  assert.equal(went(move('opus', 'sonnet', 36_000, { past: [took(18), took(30), took(18, 'p/haiku'), took(18, 'p/sonnet', 'plan'), { mode: 'execute', model: 'p/sonnet', reply: null }] }))[0], 'opus', 'two records of that line are too few');
});

test('with nothing to lose, or nothing to compare, the line is followed', () => {
  assert.deepEqual(went(move('opus', 'sonnet', 60_000, { agoMs: 300_001 })), ['sonnet', null], "the chat's own cache is older than five minutes");
  assert.equal(went(move('opus', 'sonnet', 60_000, { agoMs: 300_000 }))[0], 'opus', 'five minutes itself is still live');
  assert.deepEqual(went(move('opus', 'sonnet', 60_000, { chat: { tokens: 0, answered: [] } })), ['sonnet', null], 'a new chat, or one just compacted');
  assert.deepEqual(went(move('opus', 'sonnet', 60_000, { chat: { tokens: 60_000, answered: [{ providerID: 'p', id: 'flash', tokens: 60_000, agoMs: 1000 }, { providerID: 'p', id: 'opus', tokens: 50_000, agoMs: 9000 }] } })), ['sonnet', null], "the last answer was not the chat's model's");
  assert.deepEqual(went(move('haiku', 'sonnet', 60_000)), ['sonnet', null], 'a step up is what the line asked for');
  assert.deepEqual(went(move('plain', 'cheap', 150_000)), ['cheap', null], 'with no cached-read price there is no cache to lose');
  assert.deepEqual(went(move('opus', 'sonnet', 60_000, { current: pick('review') })), ['sonnet', null], "the chat's model is not one of this mode's models");
  assert.deepEqual(went(move('opus', 'sonnet', 60_000, { current: null })), ['sonnet', null], "the chat's model is not known");
});

test('a missing price or a size that could not be read means no cost check, and the note says so', () => {
  assert.deepEqual(went(move('opus', 'zero', 60_000)), ['zero', 'no price listed, so no cost check'], '$0 can mean not listed');
  assert.deepEqual(went(move('bare', 'sonnet', 60_000)), ['sonnet', 'no price listed, so no cost check']);
  assert.deepEqual(went(move('opus', 'sonnet', 60_000, { chat: null })), ['sonnet', "the chat's size could not be read, so no cost check"]);
  assert.deepEqual(went(move('opus', 'sonnet', 60_000, { chat: null, current: pick('review') })), ['sonnet', null], 'nothing would have been checked anyway');
});

test('another effort of the same model is not a step down', () => {
  const lists = { modes: { ...settings.modes, execute: [entry('opus', 'the usual work'), entry('opus', 'hard problems', 'high')] } };
  const result = route(sure('execute', 0.9, { execute: { index: 1, confidence: 0.8 } }), lists, priced as never, { needsImage: false, tokens: 0, chat: { tokens: 60_000, answered: [{ providerID: 'p', id: 'opus', tokens: 60_000, agoMs: 1000 }] } }, pick('opus'));
  assert.deepEqual(result, { switch: true, mode: 'execute', agent: 'build', model: pick('opus', 'high'), fit: 0.8, note: null });
});

const standing = (index: number | null, input: string | null, output: string | null) => ({ index, coding: null, inputPerMillion: input, outputPerMillion: output, outPerRequest: null });
const twoPlan = withPlan(entry('plan'), entry('deep'));
const ranks = new Map([['p/plan', standing(30, '0.15', '0.5')], ['p/deep', standing(60, '2', '10')]]);
const sizedAs = (size: string, confidence = 0.9) => ({ ...sure('plan'), sizes: { plan: { size, confidence } } }) as never;

// Since 25 Nov an unsure size takes the strongest too: unclear work counts as big (the owner, after the size measurements).
test('big takes the strongest, small the cheapest, an unsure size the strongest, and no size answer the first model, each with its note', () => {
  assert.deepEqual(route(sizedAs('big'), twoPlan, models, nothing, null, 'plan', ranks), { switch: true, mode: 'plan', agent: 'plan', model: pick('deep'), fit: 0.9, note: 'big work, so the highest index' });
  assert.deepEqual(route(sizedAs('small', 0.8), twoPlan, models, nothing, null, 'plan', ranks), { switch: true, mode: 'plan', agent: 'plan', model: pick('plan'), fit: 0.8, note: 'small work, so the cheapest' });
  const unsure = { switch: true, mode: 'plan', agent: 'plan', model: pick('deep'), fit: null, note: 'not sure how big the work is, so the highest index' };
  assert.deepEqual(route(sizedAs('big', 0.49), twoPlan, models, nothing, null, 'plan', ranks), unsure);
  // A decider that gives no size (none asked back, or a malformed one) does not make every message buy the dearest model.
  assert.deepEqual(route(sure('plan'), twoPlan, models, nothing, null, 'plan', ranks), { ...unsure, model: pick('plan'), note: 'no size answer, so the first model is picked' }, 'no size answer');
});

test('with no standings given a mode keeps today’s rule; with unread standings, the first model and a note', () => {
  assert.deepEqual(route(sizedAs('big'), twoPlan, models, nothing, null), { switch: true, mode: 'plan', agent: 'plan', model: pick('plan'), fit: null, note: null });
  assert.deepEqual(route(sizedAs('big'), twoPlan, models, nothing, null, 'plan', null), { switch: true, mode: 'plan', agent: 'plan', model: pick('plan'), fit: null, note: 'the index and prices could not be read in time, so the first model is picked' });
  assert.deepEqual(route(sizedAs('big'), three, models, nothing, null, 'plan', null), route(sizedAs('big'), three, models, nothing, null), 'a mode with lines never looks at the standings');
});

test('the first model is the first usable one', () => {
  const gone = withPlan(entry('gone'), entry('plan'), entry('deep'));
  assert.deepEqual(route(sizedAs('big'), gone, models, nothing, null, 'plan', new Map([['p/plan', standing(30, '1', '1')]])), { switch: true, mode: 'plan', agent: 'plan', model: pick('plan'), fit: null, note: 'no index for deep, so the first model is picked' });
});

// A long chat on the weaker model, whose cached read is the dearer one: each request on the stronger model costs less there, so by price alone
// the move up looks like a step down (seen on 22 Dec 2026: "implement the new billing flow across every service" stayed on Kimi).
const readers = [...priced, wide('kimi', price('2', '10', '0.2', '0'))];
const byIndex = new Map([['p/kimi', standing(43, '2', '10')], ['p/sonnet', standing(52, '2', '10')]]);
/** Execute holds kimi, then sonnet; the chat is on `from`, which answered a minute ago. */
const longChat = (from: string, tokens: number, answer: object, lines: readonly [string, string] = ['', ''], standings: typeof byIndex | undefined = byIndex) =>
  went(route({ ...sure('execute'), ...answer } as never, { modes: { ...settings.modes, execute: [entry('kimi', lines[0]), entry('sonnet', lines[1])] } }, readers as never, { needsImage: false, tokens: 0, chat: { tokens, answered: [{ providerID: 'p', id: from, tokens, agoMs: 60_000 }] } }, pick(from), 'plan', standings));
const work = (size: string, confidence = 0.9) => ({ sizes: { execute: { size, confidence } } });

test('big or unclear work moves up to the strongest model whatever reading the chat again costs', () => {
  assert.deepEqual(longChat('kimi', 60_000, work('big')), ['sonnet', 'big work, so the highest index']);
  assert.deepEqual(longChat('kimi', 60_000, work('big', 0.4)), ['sonnet', 'not sure how big the work is, so the highest index']);
});

test("a line that names the model with the higher index is a step up, so it is followed; with no index the price of a request still tells", () => {
  const line = { lines: { execute: { index: 1, confidence: 0.8 } } }, lines = ['small, clear changes', 'big features'] as const;
  assert.deepEqual(longChat('kimi', 60_000, line, lines), ['sonnet', null]);
  assert.deepEqual(longChat('kimi', 60_000, line, lines, new Map()), ['kimi', "moving this chat to p/sonnet would cost about $0.14 to read it again and save about $0.03 over 6 requests, so the chat's model stays"]);
});

test('small work does not move to the cheapest model when, in a chat this long, that model costs no less a request', () => {
  assert.deepEqual(longChat('sonnet', 60_000, work('small')), ['sonnet', "small work, so the cheapest; in a chat this long p/kimi costs no less a request, so the chat's model stays"]);
  assert.deepEqual(longChat('sonnet', 1000, work('small')), ['kimi', 'small work, so the cheapest'], 'in a short chat it does, and the move pays');
  const line = { lines: { execute: { index: 0, confidence: 0.8 } } };
  assert.deepEqual(longChat('sonnet', 60_000, line, ['frontend work', 'the usual work']), ['kimi', null], "the person's own line is still followed");
});

test('sizesFor asks only where Relay can rank and the strongest is not the cheapest', () => {
  const dominant = new Map([['p/plan', standing(30, '2', '10')], ['p/deep', standing(60, '0.15', '0.5')]]);
  assert.deepEqual(sizesFor(twoPlan, models, nothing, null, ranks), ['plan']);
  assert.deepEqual(sizesFor(twoPlan, models, nothing, null, dominant), [], 'the strongest is also the cheapest');
  assert.deepEqual(sizesFor(twoPlan, models, nothing, null, null), [], 'unread');
  assert.deepEqual(sizesFor(twoPlan, models, nothing, null, new Map()), [], 'unranked');
  assert.deepEqual(sizesFor(three, models, nothing, null, ranks), [], 'lines are asked instead');
  assert.deepEqual(route(sure('plan'), twoPlan, models, nothing, null, 'plan', dominant), { switch: true, mode: 'plan', agent: 'plan', model: pick('deep'), fit: null, note: null }, 'it takes all the work');
});

test('the cache time OpenCode lists replaces the five minutes', () => {
  // An hour's cache, ten minutes after the last answer: the move from opus to sonnet still costs a re-read and does not pay.
  assert.equal(went(move('opus', 'sonnet', 60_000, { agoMs: 600_000, models: lasting(3_600_000) }))[0], 'opus');
  // Without a listed time, ten minutes is past the cache, so nothing is lost by moving.
  assert.deepEqual(went(move('opus', 'sonnet', 60_000, { agoMs: 600_000 })), ['sonnet', null]);
  // A cache time of 0 means there is never a cache to lose.
  assert.deepEqual(went(move('opus', 'sonnet', 60_000, { agoMs: 1_000, models: lasting(0) })), ['sonnet', null]);
  // Only the chat's own model counts for its cache: an hour on the pick alone does not keep the chat on opus.
  assert.deepEqual(went(move('opus', 'sonnet', 60_000, { agoMs: 600_000, models: lasting(3_600_000, ['sonnet']) })), ['sonnet', null]);
});

// An effort change on the same model. Google's and Kimi's docs (30 Nov 2026) say it throws the cache away, so a lower effort is weighed like a step down.
const efforts = priced.map(model => model.id === 'opus' ? { ...model, variants: ['low', 'medium', 'high', 'High', 'thinking'] } : model);
/** A chat of 60,000 tokens on opus at `from`, which answered `agoMs` ago (a minute); the line points at opus at `to`, second in the Execute list. */
function effort(from: string | null, to: string | null, extra: { agoMs?: number; past?: object[] } = {}) {
  const chat = { tokens: 60_000, answered: [{ providerID: 'p', id: 'opus', tokens: 60_000, agoMs: extra.agoMs ?? 60_000 }] };
  const lists = { modes: { ...settings.modes, execute: [entry('opus', 'the usual work', from), entry('opus', 'small, clear changes', to)] } };
  const result = route(sure('execute', 0.9, { execute: { index: 1, confidence: 0.8 } }), lists, efforts as never, { needsImage: false, tokens: 0, chat, past: extra.past } as never, pick('opus', from));
  return result.switch ? [result.model.variant, result.note] : ['no switch', result.note];
}
/** Three replies in Execute at each effort, of three requests each, costing `high` and `low` in all. */
const replies = (high: string, low: string) => (['high', 'low'] as const).flatMap(variant => [1, 2, 3].map(() => ({ mode: 'execute', model: `p/opus#${variant}`, reply: { requests: 3, costUsd: variant === 'high' ? high : low } })));

test('a lower effort on the same model, while its cache lives, is made only when the last replies show it pays', () => {
  // Reading 60,000 tokens again on opus costs 60,000 x ($5 - $0.20) a million = $0.288.
  assert.deepEqual(effort('high', 'low'), ['high', 'lowering the effort to low would make p/opus read this chat again, and there are too few replies at each effort to show it pays, so the chat keeps high']);
  // $0.10 against $0.02 a request saves $0.24 over 3 requests: less than one and a half times $0.288.
  assert.deepEqual(effort('high', 'low', { past: replies('0.3', '0.06') }), ['high', 'lowering the effort to low would cost about $0.29 to read this chat again and save about $0.24 over 3 requests, so the chat keeps high']);
  // $0.50 against $0.05 a request saves $1.35 over 3 requests: it pays.
  assert.deepEqual(effort('high', 'low', { past: replies('1.5', '0.15') }), ['low', null]);
});

test('a higher effort, a cache that has run out, and effort names outside the known list move as before', () => {
  assert.deepEqual(effort('low', 'high'), ['high', null], 'a step up always goes');
  assert.deepEqual(effort('high', 'low', { agoMs: 600_000 }), ['low', null], 'ten minutes on: no cache to lose');
  for (const [from, to] of [['High', 'low'], ['high', 'thinking'], [null, 'low'], ['high', null]] as const) assert.deepEqual(effort(from, to)[1], null, `${from} to ${to}`);
});

test('a lower effort goes when reading the chat again costs nothing: a model with no cache price', () => {
  // With no cached-read or cache-write price, reading and writing cost what input costs, so a new effort loses nothing.
  const models = priced.map(model => model.id === 'plain' ? { ...model, variants: ['low', 'high'] } : model);
  const chat = { tokens: 60_000, answered: [{ providerID: 'p', id: 'plain', tokens: 60_000, agoMs: 60_000 }] };
  const lists = { modes: { ...settings.modes, execute: [entry('plain', 'the usual work', 'high'), entry('plain', 'small, clear changes', 'low')] } };
  const result = route(sure('execute', 0.9, { execute: { index: 1, confidence: 0.8 } }), lists, models as never, { needsImage: false, tokens: 0, chat } as never, pick('plain', 'high'));
  assert.deepEqual(result.switch ? [result.model.variant, result.note] : null, ['low', null]);
});
