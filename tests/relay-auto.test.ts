import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BUSY_CHECK_MS, relayAutoHook, relayReplyHook } from '../src/relay-auto.js';
import { CATCH_UP_MS, notePick, relayCommand, turnOff } from '../src/relay-command.js';
import { recentDecisions } from '../src/relay-store.js';
import { reviewRules } from '../src/router.js';
import { fakeModels, fakeRelay } from './relay-fakes.js';

type Fake = ReturnType<typeof fakeRelay>;
const event = (text: string, metadata?: Record<string, unknown>, sessionID = 'ses-1') => ({ sessionID, messageID: 'msg-1', delivery: 'steer', prompt: { text, files: [], agents: [], skills: [] }, ...(metadata ? { metadata } : {}) });
const turnOn = (f: Fake, sessionID = 'ses-1') => { f.data.set(`relay/on/${sessionID}`, true); return f; };
const names = (f: Fake) => f.calls.map(call => call.name);
const switches = (f: Fake) => names(f).filter(name => ['switchAgent', 'switchModel', 'put', 'remove'].includes(name));
const last = async (f: Fake) => (await recentDecisions({ get: async key => structuredClone(f.data.get(key)) }))[0];
/** Whether a promise settles (either way) within `ms`, instead of hanging. */
const settles = async (promise: Promise<unknown>, ms: number): Promise<boolean> => {
  const late = Symbol('late');
  const result = await Promise.race([promise.then(() => true, () => true), new Promise(done => setTimeout(() => done(late), ms))]);
  return result !== late;
};

test('with the switch on, a message is placed like /relay places one and recorded, and the hook itself sends nothing', async () => {
  const f = turnOn(fakeRelay());
  await relayAutoHook(f.deps)(event('fix the login test'));
  assert.deepEqual(switches(f), ['switchAgent', 'switchModel', 'remove']);
  assert.equal(names(f).includes('prompt'), false, 'the host sends the message, not the hook');
  const record = await last(f);
  assert.deepEqual([record.kind, record.sessionID, record.mode, record.model, record.note], ['chat', 'ses-1', 'execute', 'p/exec#high', null]);
  const review = turnOn(fakeRelay({ decision: { choice: 'review', confidence: 0.9 } }));
  await relayAutoHook(review.deps)(event('check my last change'));
  assert.deepEqual(review.calls.find(call => call.name === 'put')?.input, { sessionID: 'ses-1', key: 'relay-review-rules', value: reviewRules });
});

test('a chat with the switch off, a message /relay already placed and a blank message are left alone', async () => {
  for (const [label, f, input] of [
    ['off', fakeRelay(), event('fix the login test')],
    ['marked by /relay', turnOn(fakeRelay()), event('fix the login test', { relay: 'sent' })],
    ['blank', turnOn(fakeRelay()), event('   ')],
  ] as const) {
    await relayAutoHook(f.deps)(input);
    assert.equal(names(f).includes('decisions'), false, `${label}: no decider request`);
    assert.deepEqual(switches(f), [], `${label}: nothing switched`);
    assert.equal(await last(f), undefined, `${label}: nothing recorded`);
  }
});

test('the switch is per chat', async () => {
  const f = turnOn(fakeRelay(), 'ses-1');
  await relayAutoHook(f.deps)(event('fix the login test', undefined, 'ses-2'));
  assert.equal(names(f).includes('decisions'), false);
});

test('with the switch on, an unsure answer keeps the chat as it is', async () => {
  const f = turnOn(fakeRelay({ decision: { choice: 'execute', confidence: 0.59 } }));
  await relayAutoHook(f.deps)(event('ok'));
  assert.deepEqual(switches(f), []);
  const record = await last(f);
  assert.deepEqual([record.mode, record.model, record.confidence, record.note], [null, null, 0.59, 'not sure, so the chat stays as it is']);
});

const spare = { providerID: 'd', id: 'spare', variant: null };
/** The decider has no credit left; the backup answers. */
const creditless = (request: { model: { id: string } }) => { if (request.model.id === 'judge') throw new Error('no credit'); return { choice: 'execute', confidence: 0.9 }; };

test('with the switch on, the backup decider places the message when the decider gives no answer, and the note says so', async () => {
  const f = turnOn(fakeRelay({ settings: { backup: spare }, decision: creditless }));
  await relayAutoHook(f.deps)(event('subagent'));
  assert.deepEqual(f.calls.filter(call => call.name === 'decisions').map(call => (call.input as { model: { id: string } }).model.id), ['judge', 'spare']);
  assert.deepEqual(switches(f), ['switchAgent', 'switchModel', 'remove']);
  assert.equal(names(f).includes('prompt'), false, 'the host sends the message, once');
  const record = await last(f);
  assert.deepEqual([record.mode, record.model, record.note], ['execute', 'p/exec#high', 'the backup decider answered (the decider gave no answer: no credit)']);
  const both = turnOn(fakeRelay({ settings: { backup: spare }, decision: new Error('no credit') }));
  await relayAutoHook(both.deps)(event('subagent'));
  assert.deepEqual([switches(both), names(both).includes('prompt')], [[], false]);
  assert.equal((await last(both)).note, 'the decider gave no answer: no credit; the backup decider gave no answer: no credit');
});

test('a busy chat is not waited for: nothing is switched and the record says why', async () => {
  assert.equal(BUSY_CHECK_MS, 300);
  const f = turnOn(fakeRelay({ busyMs: 2000 }));
  const started = Date.now();
  await relayAutoHook(f.deps)(event('fix the login test'));
  assert.ok(Date.now() - started < 1500, 'held for the short check only');
  assert.ok(names(f).indexOf('decisions') < names(f).indexOf('wait') && names(f).includes('decisions'), 'the hook asks first: the reply may end meanwhile');
  assert.deepEqual(switches(f), []);
  assert.equal((await last(f)).note, 'the chat was still busy after 0.3 seconds');
});

// 22 Dec 2026: in the terminal app a message that Relay left alone looked like any other message; only the panel's Recent choices said why.
test('a message that Relay did not place gives a notice with the reason, and a placed one gives none', async () => {
  for (const [options, reason] of [
    [{ decision: { choice: 'execute', confidence: 0.59 } }, 'not sure, so the chat stays as it is'],
    [{ busyMs: 1000 }, 'the chat was still busy after 0.3 seconds'],
    [{ decision: new Error('no credit') }, 'the decider gave no answer: no credit'],
    [{ fail: { switchModel: new Error('model gone') } }, 'model not switched: model gone'],
  ] as const) {
    const f = turnOn(fakeRelay(options));
    await relayAutoHook(f.deps)(event('fix the login test'));
    assert.deepEqual(f.notices, [['ses-1', `Relay did not place this message: ${reason}.`]]);
  }
  const placed = turnOn(fakeRelay()), off = fakeRelay({ decision: new Error('no credit') });
  for (const f of [placed, off]) await relayAutoHook(f.deps)(event('fix the login test'));
  assert.deepEqual([placed.notices, off.notices], [[], []], 'a chat with the switch off gets none either');
});

// 22 Dec 2026: Relay overruled a model picked by hand on the next message. The owner chose that it turns itself off in that chat.
const never = () => new Promise<never>(() => undefined);
/** A chat with the switch on after one placed message: Relay left it on p/exec#high and the build agent; it was on p/usual before. */
const placed = async (options?: Parameters<typeof fakeRelay>[0]) => { const f = turnOn(fakeRelay(options)); await relayAutoHook(f.deps)(event('fix the login test')); f.calls.length = 0; f.notices.length = 0; return f; };
/** What a person's pick does in the terminal app: its Relay part says so at once, and the model reaches the chat with the next message. */
const pick = (f: Fake, id: string, variant: string | null = null) => { notePick(f.deps.left, 'ses-1', { providerID: 'p', id, variant }); f.chat.model = { providerID: 'p', id, variant: variant ?? 'default' }; };
const isOn = (f: Fake) => f.data.get('relay/on/ses-1') === true;

test('a model or an effort picked by hand turns Relay off in that chat, and the message goes out on it', async () => {
  for (const [id, variant, name] of [['eyes', null, 'p/eyes'], ['exec', null, 'p/exec']] as const) {
    const f = await placed(); pick(f, id, variant);
    await relayAutoHook(f.deps)(event('now the other test'));
    assert.deepEqual([names(f).includes('decisions'), switches(f), isOn(f)], [false, ['remove'], false], 'nothing asked or switched; the review rules go');
    const record = await last(f);
    assert.deepEqual([record.mode, record.model, record.from, record.messageID, record.note], [null, null, name, 'msg-1', `you picked ${name} yourself, so Relay turned itself off in this chat`]);
    assert.deepEqual(f.notices, [['ses-1', `You picked the model yourself, so Relay is off in this chat. It stays on ${name} and the build agent. /relay on turns it on again.`]]);
  }
});

test('a model that nobody picked leaves Relay on, and the message is placed', async () => {
  const cases: [string, (f: Fake) => void, Record<string, unknown>?][] = [
    ['shift+tab changes the agent, and the model with it', f => { pick(f, 'eyes'); f.chat.agent = 'plan'; }],
    ['the message came with another model than the picked one', f => { pick(f, 'eyes'); f.chat.model = { providerID: 'p', id: 'review', variant: 'default' }; }],
    ["Relay's own model", f => pick(f, 'exec', 'high')],
    ['a custom command with its own model: the terminal part says nothing', f => { f.chat.model = { providerID: 'p', id: 'eyes', variant: 'default' }; }],
    ['a window, whose messages name their model', f => pick(f, 'eyes'), { model: { providerID: 'p', modelID: 'eyes' } }],
    ['the model from before the switch, while the message box may still be catching up', f => pick(f, 'usual')],
    ['a chat that Relay does not remember', f => { f.deps.left.clear(); pick(f, 'eyes'); }],
  ];
  for (const [label, change, metadata] of cases) {
    const f = await placed(); change(f);
    await relayAutoHook(f.deps)(event('now the other test', metadata));
    assert.deepEqual([names(f).includes('decisions'), isOn(f), f.chat.model.id, f.notices], [true, true, 'exec', []], label);
  }
  const later = await placed(); later.deps.left.get('ses-1')!.at -= CATCH_UP_MS; pick(later, 'usual');
  await relayAutoHook(later.deps)(event('now the other test'));
  assert.equal(isOn(later), false, 'once the message box has caught up, the model from before is a pick like any other');
});

test("a pick counts for the next message only: 2.3.0's message box goes on sending the model that came with shift+tab", async () => {
  const f = await placed(); pick(f, 'eyes'); f.chat.agent = 'plan';
  await relayAutoHook(f.deps)(event('one'));
  f.chat.model = { providerID: 'p', id: 'eyes', variant: 'default' };
  await relayAutoHook(f.deps)(event('two'));
  assert.deepEqual([isOn(f), f.chat.model.id], [true, 'exec']);
});

test('a pick made while Relay is still placing the message before counts for the next one', async () => {
  const f: Fake = turnOn(fakeRelay({ decision: () => { notePick(f.deps.left, 'ses-1', { providerID: 'p', id: 'eyes', variant: null }); return { choice: 'execute', confidence: 0.9 }; } }));
  await relayAutoHook(f.deps)(event('one'));
  assert.equal(f.chat.model.id, 'exec');
  f.chat.model = { providerID: 'p', id: 'eyes', variant: 'default' };
  await relayAutoHook(f.deps)(event('two'));
  assert.equal(isOn(f), false);
});

test('when the switch cannot be saved, the message still goes out on the picked model, nothing says that Relay is off, and the next message tries again', async () => {
  const f = await placed({ readMs: 200 }), set = f.deps.store.set; pick(f, 'eyes');
  for (const broken of [async () => { throw new Error('disk full'); }, never]) {
    f.deps.store.set = broken as never;
    assert.equal(await settles(relayAutoHook(f.deps)(event('two')), 1500), true);
    assert.deepEqual([names(f).includes('decisions'), switches(f), f.chat.model.id, isOn(f), f.notices], [false, [], 'eyes', true, []]);
  }
  f.deps.store.set = set;
  await relayAutoHook(f.deps)(event('three'));
  assert.deepEqual([isOn(f), f.notices.length], [false, 1]);
});

// In the terminal app a message typed while Relay was still placing the one before took the chat back to the old model, and the running reply with it: 6 of 6 plans (22 Dec).
test("the old model that a late message box sends is taken back at once, before Relay reads, asks or waits, and while the chat is working", async () => {
  const f = await placed({ readMs: 150 }); f.chat.model = { providerID: 'p', id: 'usual', variant: 'default' };
  f.deps.left.get('ses-1')!.at -= CATCH_UP_MS / 2;
  f.deps.decide = never; f.deps.session = { ...f.deps.session, wait: never } as never;
  await relayAutoHook(f.deps)(event('and the docs'));
  assert.deepEqual(names(f).slice(0, 3), ['storageGet', 'get', 'switchModel'], 'the switch, the chat, and the model is back');
  assert.deepEqual([switches(f), f.chat.model], [['switchModel'], { providerID: 'p', id: 'exec', variant: 'high' }]);
  const left = f.deps.left.get('ses-1')!;
  assert.ok(Date.now() - left.at < CATCH_UP_MS / 2, 'the box gets its time again after this switch');
  assert.deepEqual(left.from, { providerID: 'p', id: 'usual', variant: null });
});

test('any other model is not taken back like that, nor is the old one later on or from a window', async () => {
  const old = { providerID: 'p', id: 'usual', variant: 'default' };
  const cases: [string, (f: Fake) => void, Record<string, unknown>?][] = [
    ['later', f => { f.chat.model = old; f.deps.left.get('ses-1')!.at -= CATCH_UP_MS; }],
    ['another model', f => { f.chat.model = { providerID: 'p', id: 'eyes', variant: 'default' }; }],
    ['a window', f => { f.chat.model = old; }, { model: { providerID: 'p', modelID: 'usual' } }],
  ];
  for (const [label, change, metadata] of cases) {
    const f = await placed(); change(f);
    await relayAutoHook(f.deps)(event('and the docs', metadata));
    assert.ok(names(f).indexOf('decisions') < names(f).indexOf('switchModel'), `${label}: placed like any message`);
  }
  const failing = await placed(), session = failing.deps.session; let tries = 0;
  failing.chat.model = old;
  failing.deps.session = { ...session, switchModel: async (input: never) => { if (++tries === 1) throw new Error('model gone'); return session.switchModel(input); } } as never;
  await relayAutoHook(failing.deps)(event('and the docs'));
  assert.deepEqual([failing.chat.model.id, (await last(failing)).note], ['exec', "Relay's model not put back: model gone"], 'the message is still placed');
});

// The message after a one-off `/relay` comes with the late box's model just the same, and there Relay's switch is off.
test('after a single /relay message the late box is taken back too; that is all Relay does in a chat with the switch off, and nothing after /relay off', async () => {
  const old = { providerID: 'p', id: 'usual', variant: 'default' }, once = async () => { const f = fakeRelay(); await relayCommand(f.deps).execute({ sessionID: 'ses-1', prompt: { text: 'fix the login test' }, delivery: 'steer' } as never); f.chat.model = old; f.calls.length = 0; return f; };
  const quick = await once(); await relayAutoHook(quick.deps)(event('and the docs'));
  assert.deepEqual([switches(quick), quick.chat.model, names(quick).includes('decisions')], [['switchModel'], { providerID: 'p', id: 'exec', variant: 'high' }, false]);
  const later = await once(); later.deps.left.get('ses-1')!.at -= CATCH_UP_MS; await relayAutoHook(later.deps)(event('and the docs'));
  const window = await once(); await relayAutoHook(window.deps)(event('and the docs', { model: { providerID: 'p', modelID: 'usual' } }));
  const off = await once(); await turnOff(off.deps, 'ses-1' as never, 1000); off.calls.length = 0; await relayAutoHook(off.deps)(event('and the docs'));
  assert.deepEqual([later, window, off].map(f => [switches(f), f.chat.model.id]), [[[], 'usual'], [[], 'usual'], [[], 'usual']]);
});

// 22 Dec 2026 (review): with a slow decider, a message was still moved after the person had turned Relay off and read which model the chat stays on.
test('a message that is still being placed when Relay is turned off stays where the chat is', async () => {
  for (const moment of ['while the decider works', 'while the chat is waited for'] as const) {
    const f = turnOn(fakeRelay({ chat: { agent: 'build' }, decision: { choice: 'review', confidence: 0.95 } })), { decide, session } = f.deps;
    const off = async () => { await turnOff(f.deps, 'ses-1' as never, 1000); f.calls.length = 0; };
    if (moment === 'while the decider works') f.deps.decide = async (...args) => { const answer = await decide(...args); await off(); return answer; };
    else f.deps.session = { ...session, wait: async (input: never) => { await session.wait(input); await off(); } } as never;
    await relayAutoHook(f.deps)(event('look at my change'));
    assert.deepEqual([switches(f), f.chat.agent, f.chat.model.id], [[], 'build', 'usual'], moment);
    assert.deepEqual(f.notices, [['ses-1', 'Relay did not place this message: Relay was turned off in this chat meanwhile.']]);
  }
});

test('a call that never answers or throws never holds the message long, and the hook never rejects', async () => {
  const flag = turnOn(fakeRelay({ readMs: 20 })), get = flag.deps.store.get;
  flag.deps.store.get = key => key.startsWith('relay/on/') ? new Promise(() => undefined) : get(key);
  assert.equal(await settles(relayAutoHook(flag.deps)(event('fix it')), 300), true, 'the switch read hangs');
  assert.equal(names(flag).includes('decisions'), false);
  const models = turnOn(fakeRelay({ readMs: 20 }));
  models.deps.chatModels = () => new Promise(() => undefined);
  assert.equal(await settles(relayAutoHook(models.deps)(event('fix it')), 300), true, 'the model list hangs');
  assert.match((await last(models)).note!, /did not answer within 0\.02 seconds/);
  const switching = turnOn(fakeRelay({ readMs: 20 }));
  switching.deps.session.switchModel = () => new Promise(() => undefined);
  assert.equal(await settles(relayAutoHook(switching.deps)(event('fix it')), 300), true, 'a model switch never answers');
  const decider = turnOn(fakeRelay({ decision: 'never', decideMs: 20 }));
  assert.equal(await settles(relayAutoHook(decider.deps)(event('fix it')), 300), true, 'the decider hangs');
  for (const fail of [{ storageGet: new Error('storage offline') }, { get: new Error('no such chat') }, { switchModel: new Error('model gone') }, { storageSet: new Error('disk full') }] as const) {
    const f = turnOn(fakeRelay({ fail }));
    await assert.doesNotReject(relayAutoHook(f.deps)(event('fix it')), JSON.stringify(Object.keys(fail)));
  }
  await assert.doesNotReject(relayAutoHook(fakeRelay().deps)({ sessionID: 'ses-1' } as never), 'an event with no prompt');
});

test('with the switch on, a picture Desktop uploaded counts as a picture, and its other uploads as files', async () => {
  // Desktop 2.3.0 sends a pasted picture or file as an upload: a line with its path in the text, an entry in the message's metadata, and no file part (17 Nov).
  const asked = (f: Fake) => (f.calls.find(call => call.name === 'decisions')?.input as { input: { text: string }[] }).input[0].text.split('\n')[1];
  const entry = (id: string) => ({ providerID: 'p', id, variant: null, useFor: '' });
  const uploads = { attachments: [{ name: 'task.png', mime: 'image/png', path: '/tmp/uploads/1/task.png' }, { name: 'notes.txt', mime: 'text/plain', path: '/tmp/uploads/2/notes.txt' }] };
  const none = turnOn(fakeRelay());
  await relayAutoHook(none.deps)(event('do what the picture says', uploads));
  assert.equal(asked(none), 'Before this message the chat was on a read-only agent, which explains and plans and cannot change files. Attached files: notes.txt (2 kB). Attached pictures: 1.');
  assert.deepEqual(switches(none), [], 'no chosen Execute model takes pictures, so nothing is switched');
  assert.match((await last(none)).note!, /no chosen Execute model takes pictures/);
  const eyes = turnOn(fakeRelay({ settings: { modes: { plan: [entry('plan')], execute: [entry('exec'), entry('eyes')], review: [entry('review')] } } }));
  await relayAutoHook(eyes.deps)(event('do what the picture says', uploads));
  assert.deepEqual((eyes.calls.find(call => call.name === 'switchModel')?.input as { model: unknown }).model, { providerID: 'p', id: 'eyes' });
  for (const odd of [{ attachments: 'task.png' }, { attachments: [null, 3, { name: 'x.png', mime: 5, path: '/x.png' }, { name: 'y.png', mime: 'image/png' }] }]) {
    const f = turnOn(fakeRelay());
    await relayAutoHook(f.deps)(event('do what the picture says', odd));
    assert.match(asked(f), /Attached files: none\. Attached pictures: 0\.$/, JSON.stringify(odd));
  }
});

// What the reply took. The messages are shaped as OpenCode 2.3.0 gives them (18 Nov); `msg-1` is the id the hook's event carries.
const replied = (created: number) => [
  { id: 'msg-1', type: 'user', time: { created }, text: 'never read' },
  { id: 'a1', type: 'assistant', time: { created: created + 20, firstToken: created + 900, completed: created + 1500 }, model: { providerID: 'p', id: 'exec', variant: 'high' }, tokens: { input: 84_000, output: 300, reasoning: 0, cache: { read: 1200, write: 0 } }, cost: 0.21 },
  { id: 'a2', type: 'assistant', time: { created: created + 1600, firstToken: created + 1700, completed: created + 2000 }, model: { providerID: 'p', id: 'exec', variant: 'high' }, tokens: { input: 400, output: 80, reasoning: 0, cache: { read: 85_500, write: 0 } }, cost: 0.01 },
  { id: 'i1', type: 'idle', time: { created: created + 2010 } },
];
const sleep = (ms: number) => new Promise<void>(done => setTimeout(done, ms));

const prices = { inputPerMillion: '3', outputPerMillion: '15', cacheReadPerMillion: '0.3', cacheWritePerMillion: '3.75' };
const priced = fakeModels.map(model => model.id === 'exec' ? { ...model, cost: { ...model.cost, ...prices } } : model);
const total = { input: 84_400, output: 380, reasoning: 0, cacheRead: 86_700, cacheWrite: 0, costUsd: '0.22' };

test("when a chat goes idle, what the reply to each placed message took is read from the chat's own record and kept; no model is asked", async () => {
  const f = turnOn(fakeRelay({ messages: replied(1000), models: priced }));
  await relayAutoHook(f.deps)(event('fix the login test')); await sleep(20);   // the record is written after the hook returns
  assert.deepEqual([(await last(f)).messageID, (await last(f)).reply], ['msg-1', null], 'the record waits for its reply');
  f.calls.length = 0;
  await relayReplyHook(f.deps)({ sessionID: 'ses-1' });
  assert.deepEqual((await last(f)).reply, { requests: 2, fresh: 84_000, cached: 1200, costUsd: '0.21', seconds: 0.9, model: 'p/exec#high', total, prices, pricesFrom: 'opencode' });
  assert.deepEqual(names(f).filter(name => !name.startsWith('storage')), ['context', 'models'], 'one read of the chat and one of the model list, for the prices');
  f.calls.length = 0;
  await relayReplyHook(f.deps)({ sessionID: 'ses-1' });
  assert.equal(names(f).includes('context'), false, 'nothing waits, so the chat is not read again');
  await relayReplyHook(f.deps)({ sessionID: 'ses-2' });
  assert.equal(names(f).includes('context'), false, 'a chat with no record is not read');
});

test('a reply that is not there yet leaves its record waiting for the next time the chat goes idle', async () => {
  const messages: unknown[] = [];
  const f = turnOn(fakeRelay({ messages }));
  await relayAutoHook(f.deps)(event('fix the login test')); await sleep(20);
  await relayReplyHook(f.deps)({ sessionID: 'ses-1' });
  assert.deepEqual([(await last(f)).messageID, (await last(f)).reply], ['msg-1', null]);
  messages.push(...replied(1000));
  await relayReplyHook(f.deps)({ sessionID: 'ses-1' });
  assert.equal((await last(f)).reply?.requests, 2);
});

test('a model list that fails or is slow leaves the prices unknown, and the reply is still kept', async () => {
  for (const [label, list] of [['the list fails', async () => { throw new Error('no list'); }], ['the list never answers', () => new Promise<never>(() => undefined)]] as const) {
    const f = turnOn(fakeRelay({ messages: replied(1000), readMs: 100 }));
    await relayAutoHook(f.deps)(event('fix the login test')); await sleep(20);
    f.deps.chatModels = list;
    assert.equal(await settles(relayReplyHook(f.deps)({ sessionID: 'ses-1' }), 500), true, label);
    assert.deepEqual((await last(f)).reply, { requests: 2, fresh: 84_000, cached: 1200, costUsd: '0.21', seconds: 0.9, model: 'p/exec#high', total, prices: null, pricesFrom: null }, label);
  }
});

test("the idle hook prices a reply from Artificial Analysis's stored list when OpenCode lists no price, and keeps the reply when that list fails", async () => {
  const api = { inputPerMillion: '2', outputPerMillion: '10', cacheReadPerMillion: '0.1', cacheWritePerMillion: '2.5' }, unlisted = { inputPerMillion: null, outputPerMillion: null, cacheReadPerMillion: null, cacheWritePerMillion: null };
  const lent = [{ slug: 'exec', name: 'Exec', creator: 'P', released: null, index: 40, coding: null, prices: api }];
  const cases = [['a stored list', async () => lent, api, 'artificial-analysis'], ['a list that cannot be read', async () => { throw new Error('no store'); }, unlisted, null]] as const;
  for (const [label, borrowedPrices, prices, pricesFrom] of cases) {
    const f = turnOn(fakeRelay({ messages: replied(1000) }));
    await relayAutoHook(f.deps)(event('fix the login test')); await sleep(20);
    await relayReplyHook({ ...f.deps, borrowedPrices })({ sessionID: 'ses-1' });
    const reply = (await last(f)).reply;
    assert.deepEqual([reply?.prices, reply?.pricesFrom, reply?.requests], [prices, pricesFrom, 2], label);
  }
});

test('the idle hook never throws and never holds a chat for long', async () => {
  for (const [label, options] of [['the chat cannot be read', { fail: { context: new Error('no such chat') } }], ['the chat never answers', { messages: 'never' }], ['the record cannot be saved', { messages: replied(1000) }]] as const) {
    const f = turnOn(fakeRelay({ ...options, readMs: 60 }));
    await relayAutoHook(f.deps)(event('fix the login test')); await sleep(20);
    if (label === 'the record cannot be saved') f.deps.store.set = async () => { throw new Error('disk full'); };
    assert.equal(await settles(relayReplyHook(f.deps)({ sessionID: 'ses-1' }), 500), true, label);
    assert.equal((await last(f)).reply, null, label);
  }
  const broken = fakeRelay({ fail: { storageGet: new Error('storage is down') } });
  await assert.doesNotReject(relayReplyHook(broken.deps)({ sessionID: 'ses-1' }));
});

// Last on purpose: a write that never finishes holds Relay's storage queue for the rest of this file.
test('a record write that never finishes does not hold the message', async () => {
  const record = turnOn(fakeRelay({ readMs: 2000 })), set = record.deps.store.set;   // a long limit, so waiting for the record would show
  record.deps.store.set = (key, value) => key === 'relay/decisions' ? new Promise(() => undefined) : set(key, value);
  assert.equal(await settles(relayAutoHook(record.deps)(event('fix it')), 300), true);
  assert.deepEqual(switches(record), ['switchAgent', 'switchModel', 'remove'], 'the message was still placed');
});
