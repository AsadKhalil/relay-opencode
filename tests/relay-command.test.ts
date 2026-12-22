import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { relayCommand, isPicture, fileSize, localPath, notePick } from '../src/relay-command.js';
import { relayAutoHook } from '../src/relay-auto.js';
import { chatSwitch, recentDecisions } from '../src/relay-store.js';
import { reviewRules } from '../src/router.js';
import { entry, fakeModels, fakeRelay } from './relay-fakes.js';

const typed = { text: 'fix the login test', files: [{ uri: 'file:///repo/a.txt', name: 'a.txt', mention: { start: 22, end: 28, text: '@a.txt' } }], agents: [], skills: [] };
type Fake = ReturnType<typeof fakeRelay>;
const run = (f: Fake, prompt: object = typed) => relayCommand(f.deps).execute({ sessionID: 'ses-1', prompt, delivery: 'steer' } as never);
const names = (f: Fake) => f.calls.map(call => call.name);
const input = (f: Fake, name: string) => f.calls.find(call => call.name === name)?.input as any;
const prompts = (f: Fake) => f.calls.filter(call => call.name === 'prompt').map(call => call.input);
const last = async (f: Fake) => (await recentDecisions({ get: async key => structuredClone(f.data.get(key)) }))[0];
// Relay marks its own send, so the hook of a chat whose switch is on leaves it alone. The host stores the metadata and does not send it to the model.
const sent = [{ ...typed, sessionID: 'ses-1', delivery: 'steer', metadata: { relay: 'sent' } }];
const switchedOn = (f: Fake, sessionID = 'ses-1') => chatSwitch({ get: async key => structuredClone(f.data.get(key)) }, sessionID);
const switches = (f: Fake) => names(f).filter(name => ['switchAgent', 'switchModel', 'put', 'remove'].includes(name));
const sleep = (ms: number) => new Promise<void>(done => setTimeout(done, ms));
/** Whether a promise settles (either way) within `ms`, instead of hanging. */
const settles = async (promise: Promise<unknown>, ms: number): Promise<boolean> => {
  const late = Symbol('late');
  const result = await Promise.race([promise.then(() => true, () => true), new Promise(done => setTimeout(() => done(late), ms))]);
  return result !== late;
};
const asked = (f: Fake) => input(f, 'decisions').input[0].text.split('\n')[1] as string;
const execute = (...list: ReturnType<typeof entry>[]) => ({ modes: { plan: [entry('plan')], execute: list, review: [entry('review')] } });

test('a sure Execute decision switches the agent, then the model, then sends once, unchanged', async () => {
  const f = fakeRelay(); await run(f);
  assert.deepEqual(names(f).filter(name => name.startsWith('switch') || name === 'prompt'), ['switchAgent', 'switchModel', 'prompt']);
  assert.deepEqual(input(f, 'switchAgent'), { sessionID: 'ses-1', agent: 'build' });
  assert.deepEqual(input(f, 'switchModel'), { sessionID: 'ses-1', model: { providerID: 'p', id: 'exec', variant: 'high' } });
  assert.deepEqual(prompts(f), sent);
});

test('Review uses the plan agent and sets the rules before the send; Plan removes them', async () => {
  const review = fakeRelay({ chat: { agent: 'build' }, decision: { choice: 'review', confidence: 0.9 } }); await run(review);
  assert.deepEqual(input(review, 'switchAgent'), { sessionID: 'ses-1', agent: 'plan' });
  assert.deepEqual(input(review, 'put'), { sessionID: 'ses-1', key: 'relay-review-rules', value: reviewRules });
  assert.ok(names(review).indexOf('put') < names(review).indexOf('prompt'));
  const plan = fakeRelay({ decision: { choice: 'plan', confidence: 0.9 } }); await run(plan);
  assert.deepEqual(input(plan, 'remove'), { sessionID: 'ses-1', key: 'relay-review-rules' });
  assert.equal(names(plan).includes('put'), false);
});

test('not sure means Plan and never build; a model with no effort is sent without a variant key', async () => {
  const f = fakeRelay({ decision: { choice: 'execute', confidence: 0.59 } }); await run(f);
  assert.equal(names(f).includes('switchAgent'), false);          // the chat was on plan already
  assert.deepEqual(input(f, 'switchModel'), { sessionID: 'ses-1', model: { providerID: 'p', id: 'plan' } });
  assert.match((await last(f)).note!, /not sure, so Plan/);
  const g = fakeRelay({ chat: { agent: 'build' }, decision: { choice: 'execute', confidence: 0.59 } }); await run(g);
  assert.deepEqual(input(g, 'switchAgent'), { sessionID: 'ses-1', agent: 'plan' });
});

test('a decider error, a slow decider and an unset decider each send unchanged with no switch, and with no decider a busy chat is not waited for', async () => {
  for (const [options, note] of [[{ decision: new Error('boom') }, /gave no answer: boom/], [{ decision: 'never', decideMs: 20 }, /took longer than/], [{ settings: { decider: null }, busyMs: 2000 }, /no decider chosen/]] as const) {
    const f = fakeRelay(options as never); await run(f);
    assert.deepEqual(switches(f), []); assert.equal(names(f).includes('wait'), !('settings' in options)); assert.deepEqual(prompts(f), sent);
    const record = await last(f);
    assert.match(record.note!, note); assert.deepEqual([record.mode, record.model, record.confidence, record.fit], [null, null, null, null]);
  }
});

test('a failed switch still sends; a failed send is reported and not repeated', async () => {
  const f = fakeRelay({ fail: { switchAgent: new Error('no such agent'), switchModel: new Error('model gone') } }); await run(f);
  assert.deepEqual(prompts(f), sent);
  const record = await last(f);
  assert.match(record.note!, /agent not switched: no such agent; model not switched: model gone/); assert.equal(record.model, null, 'the chat is not on the chosen model');
  const g = fakeRelay({ fail: { prompt: new Error('inbox closed') } });
  await assert.rejects(run(g), /inbox closed/);
  assert.equal(prompts(g).length, 1);
  assert.match((await last(g)).note!, /the message could not be sent: inbox closed/);
  const h = fakeRelay({ decision: { choice: 'review', confidence: 0.9 }, fail: { put: new Error('entry refused') } }); await run(h);
  assert.deepEqual(prompts(h), sent); assert.match((await last(h)).note!, /review rules not set: entry refused/);
});

test('a picture goes only to a model with image input, and is neither sized nor named to the decider', async () => {
  const picture = { ...typed, files: [{ uri: 'file:///repo/red.png', name: 'red.png' }] };
  const none = fakeRelay(); await run(none, picture);
  assert.deepEqual(switches(none), []); assert.equal(prompts(none).length, 1);
  assert.match((await last(none)).note!, /no chosen Execute model takes pictures/);
  assert.equal(names(none).includes('size'), false);
  assert.equal(asked(none), 'Before this message the chat was on a read-only agent, which explains and plans and cannot change files. Attached files: none. Attached pictures: 1.');
  const second = fakeRelay({ settings: execute(entry('exec', 'high'), entry('eyes')) }); await run(second, picture);
  assert.deepEqual(input(second, 'switchModel').model, { providerID: 'p', id: 'eyes' });
  for (const file of [{ uri: 'data:image/png;base64,AAAA' }, { uri: 'file:///x/Shot.JPEG?v=1' }, { name: 'a.webp', uri: 'x' }]) assert.equal(isPicture(file), true);
  for (const file of [{ uri: 'file:///repo/a.txt', name: 'a.txt' }, { uri: 'file:///repo/png.md' }, {}]) assert.equal(isPicture(file), false);
});

// 22 Dec 2026: /relay read the chat first and waited after, so "implement it" typed during a plan was judged by the reply before that plan.
test('/relay waits for the running reply before it reads the chat, so the decider sees how that reply ended', async () => {
  const said = (text: string) => ({ type: 'assistant', content: [{ type: 'text', text }] }), messages: unknown[] = [{ type: 'user', id: 'm1', text: 'look around' }, said('The reply before.'), { type: 'user', id: 'm2', text: 'plan it' }];
  const f = fakeRelay({ messages }), wait = f.deps.session.wait;
  f.deps.session = { ...f.deps.session, wait: async (input: never) => { await wait(input); if (messages.length === 3) messages.push(said('Plan: two steps.')); } } as never;
  await run(f);
  assert.ok(names(f).indexOf('idle') < names(f).indexOf('context'));
  assert.match(input(f, 'decisions').input[0].text, /The end of the chat's last reply: "Plan: two steps\."/);
});

test('a /relay message that waits for the running reply says so, because it shows nowhere in the chat until it is sent', async () => {
  const waits = fakeRelay({ busyMs: 450 }); await run(waits);
  assert.deepEqual(waits.notices, [['ses-1', 'This chat is still working. Relay sends your message when it is done.']]);
  const soon = fakeRelay({ busyMs: 20 }); await run(soon); await sleep(350);
  assert.deepEqual(soon.notices, [], 'a wait that nobody notices needs no words, also not afterwards');
});

test('a busy chat is waited for before any switch; after the ceiling, or when the wait fails, the message goes unchanged and the decider is not asked', async () => {
  const f = fakeRelay({ busyMs: 30 }); await run(f);
  assert.ok(names(f).indexOf('idle') < names(f).indexOf('switchAgent'));
  const stuck = fakeRelay({ busyMs: 300, waitMs: 20 }); await run(stuck);
  assert.deepEqual(switches(stuck), []); assert.deepEqual(prompts(stuck), sent);
  assert.equal((await last(stuck)).note, 'the chat was still busy after 0.02 seconds');
  const broken = fakeRelay({ fail: { wait: new Error('no such chat') } }); await run(broken);
  assert.deepEqual(switches(broken), []); assert.deepEqual(prompts(broken), sent);
  assert.equal((await last(broken)).note, 'could not wait for the chat: no such chat');
  assert.deepEqual([stuck, broken].map(fake => names(fake).includes('decisions')), [false, false]);
});

test('blank text is refused, and nothing is asked or sent', async () => {
  const f = fakeRelay(); await assert.rejects(run(f, { ...typed, text: '  \n' }), /type your message after \/relay/);
  assert.deepEqual(names(f), []);
});

test('/relay on and /relay off turn the switch for this chat, in any case and with spaces around, and send nothing', async () => {
  const f = fakeRelay();
  for (const [text, on] of [['on', true], ['  OFF ', false], ['On', true], ['off', false], ['ON', true]] as const) {
    await run(f, { ...typed, text, files: [] });
    assert.equal(await switchedOn(f), on, JSON.stringify(text));
  }
  assert.deepEqual(prompts(f), []); assert.equal(names(f).includes('decisions'), false, 'a toggle asks the decider nothing');
  assert.equal(await last(f), undefined, 'a toggle is not a decision');
  assert.equal(await switchedOn(f, 'ses-2'), false, 'only this chat');
  const h = fakeRelay(); await run(h, { ...typed, text: 'on second thought, fix the login test' });
  assert.deepEqual([prompts(h).length, await switchedOn(h)], [1, false], 'anything more than on or off is a message');
});

// 22 Dec 2026: /relay off left the chat on the read-only plan agent, the reviewer's model and the review rules, and said nothing.
test('/relay off takes the review rules out of the chat too, and says which model and agent the chat stays on', async () => {
  const off = { ...typed, text: 'off', files: [] };
  const review = fakeRelay({ decision: { choice: 'review', confidence: 0.9 } }); await run(review); await run(review, off);
  assert.deepEqual(review.calls.filter(call => call.name === 'remove').map(call => call.input), [{ sessionID: 'ses-1', key: 'relay-review-rules' }]);
  assert.deepEqual(review.notices, [['ses-1', 'Relay is off in this chat. It stays on p/review and the plan agent, which cannot change files (shift+tab changes the agent).']]);
  const build = fakeRelay(); await run(build); await run(build, off);
  assert.deepEqual(build.notices, [['ses-1', 'Relay is off in this chat. It stays on p/exec#high and the build agent.']]);
});

test('/relay off works when the rules cannot be removed or the chat cannot be read, and fails only when the switch cannot be saved', async () => {
  const off = { ...typed, text: 'off', files: [] }, never = () => new Promise(() => undefined);
  const broken = fakeRelay({ fail: { remove: new Error('no entry'), get: new Error('no such chat') } }); broken.data.set('relay/on/ses-1', true); await run(broken, off);
  const stuck = fakeRelay({ readMs: 20 }); stuck.data.set('relay/on/ses-1', true);
  stuck.deps.session = { ...stuck.deps.session, get: never, instructions: { entry: { remove: never } } } as never;
  assert.equal(await settles(run(stuck, off), 300), true);
  for (const f of [broken, stuck]) assert.deepEqual([await switchedOn(f), f.notices], [false, [['ses-1', 'Relay is off in this chat.']]]);
  const unsaved = fakeRelay({ fail: { storageSet: new Error('disk full') } });
  await assert.rejects(run(unsaved, off), /disk full/);
  assert.deepEqual(unsaved.notices, [], 'nothing says that Relay is off when it is not');
});

test('/relay on says that Relay is on, and a /relay message that Relay did not place says why', async () => {
  const on = fakeRelay(); await run(on, { ...typed, text: 'on', files: [] });
  assert.deepEqual(on.notices, [['ses-1', 'Relay is on in this chat: it picks the model for every message. /relay off turns it off.']]);
  const failed = fakeRelay({ decision: new Error('no credit') }), placed = fakeRelay(); await run(failed); await run(placed);
  assert.deepEqual([failed.notices, placed.notices], [[['ses-1', 'Relay did not place this message: the decider gave no answer: no credit.']], []]);
});

test('a pick made after /relay on counts before the first message too, and /relay on forgets an earlier pick', async () => {
  const eyes = { providerID: 'p', id: 'eyes', variant: null }, on = { ...typed, text: 'on', files: [] };
  const message = (f: Fake) => relayAutoHook(f.deps)({ sessionID: 'ses-1', messageID: 'msg-1', prompt: typed } as never);
  const f = fakeRelay(); await run(f, on);
  notePick(f.deps.left, 'ses-1', eyes); f.chat.model = { ...eyes, variant: 'default' }; await message(f);
  assert.deepEqual([await switchedOn(f), names(f).includes('decisions'), f.chat.model.id], [false, false, 'eyes']);
  await run(f, on); notePick(f.deps.left, 'ses-1', { ...eyes, id: 'review' }); await run(f, on);
  f.chat.model = { ...eyes, id: 'review', variant: 'default' }; await message(f);
  assert.deepEqual([await switchedOn(f), f.chat.model.id], [true, 'exec'], '/relay on hands the choice back to Relay');
  const unread = fakeRelay(); await run(unread, on); notePick(unread.deps.left, 'ses-1', eyes);
  unread.deps.session = { ...unread.deps.session, get: async () => { throw new Error('no such chat'); } } as never;
  await run(unread, on);
  assert.deepEqual([await switchedOn(unread), unread.deps.left.has('ses-1')], [true, false], 'a chat that cannot be read is turned on all the same, and the pick is forgotten');
});

test("a second /relay message puts Relay's model back before it waits for the running reply", async () => {
  const f = fakeRelay({ waitMs: 20 }); await run(f);
  f.chat.model = { providerID: 'p', id: 'usual', variant: 'default' }; f.calls.length = 0;
  f.deps.session = { ...f.deps.session, wait: (input: unknown) => { f.calls.push({ name: 'wait', input }); return new Promise(() => undefined); } } as never;
  await run(f);
  assert.deepEqual(names(f).slice(0, 2), ['get', 'switchModel']);
  assert.deepEqual([f.chat.model, prompts(f).length], [{ providerID: 'p', id: 'exec', variant: 'high' }, 1]);
});

test('a toggle waits its turn in the chat, after a /relay message typed before it', async () => {
  const f = fakeRelay({ busyMs: 20 });
  const command = relayCommand(f.deps), go = (text: string) => command.execute({ sessionID: 'ses-1', prompt: { ...typed, text }, delivery: 'steer' } as never);
  await Promise.all([go('fix the login test'), go('on')]);
  const order = f.calls.filter(call => call.name === 'prompt' || (call.name === 'storageSet' && call.input === 'relay/on/ses-1')).map(call => call.name);
  assert.deepEqual(order, ['prompt', 'storageSet']);
});

test('a chat already on the chosen agent and model is not switched again, and is waited for only before it is read', async () => {
  const f = fakeRelay({ chat: { agent: 'build', model: { providerID: 'p', id: 'exec', variant: 'high' } }, busyMs: 30 }); await run(f);
  const g = fakeRelay({ chat: { agent: 'plan', model: { providerID: 'p', id: 'plan', variant: 'default' } }, decision: { choice: 'plan', confidence: 0.9 }, busyMs: 30 }); await run(g);
  for (const fake of [f, g]) { assert.deepEqual(names(fake).filter(name => name.startsWith('switch') || name === 'wait'), ['wait'], 'nothing to switch, so it is not waited for again'); assert.equal(prompts(fake).length, 1); }
  assert.deepEqual([(await last(f)).model, (await last(g)).model], ['p/exec#high', 'p/plan']);
});

test('two /relay messages in one chat run one after the other, each on its own model', async () => {
  const f = fakeRelay({ busyMs: 20, decision: request => ({ choice: request.input[0].text.includes('first') ? 'execute' : 'plan', confidence: 0.9 }) });
  const command = relayCommand(f.deps), go = (text: string) => command.execute({ sessionID: 'ses-1', prompt: { ...typed, text }, delivery: 'steer' } as never);
  await Promise.all([go('first'), go('second')]);
  assert.deepEqual(f.calls.filter(call => ['switchModel', 'prompt'].includes(call.name)).map(call => call.name === 'prompt' ? (call.input as any).text : (call.input as any).model.id), ['exec', 'first', 'plan', 'second']);
  assert.deepEqual([f.chat.agent, f.chat.model.id], ['plan', 'plan'], 'the second message saw what the first one did to the chat, so it left build');
  const g = fakeRelay({ fail: { prompt: new Error('inbox closed') } }), failing = relayCommand(g.deps);
  await assert.rejects(failing.execute({ sessionID: 'ses-1', prompt: typed, delivery: 'steer' } as never), /inbox closed/);
  await assert.rejects(failing.execute({ sessionID: 'ses-1', prompt: typed, delivery: 'steer' } as never), /inbox closed/);
  assert.equal(prompts(g).length, 2, 'a failed message does not block the next one in that chat');
});

test('the one typed first is sent first, even when its own chat read answers later than the second one\'s', async () => {
  const h = fakeRelay({ decision: request => ({ choice: request.input[0].text.includes('first') ? 'execute' : 'plan', confidence: 0.9 }) });
  let nth = 0; const get = h.deps.session.get;
  h.deps.session = { ...h.deps.session, get: async input => { const mine = ++nth; await sleep(mine === 1 ? 40 : 0); return get(input); } };
  const slow = relayCommand(h.deps), goSlow = (text: string) => slow.execute({ sessionID: 'ses-1', prompt: { ...typed, text }, delivery: 'steer' } as never);
  await Promise.all([goSlow('first'), goSlow('second')]);
  assert.deepEqual(prompts(h).map(p => (p as { text: string }).text), ['first', 'second']);
});

test('a host call that never answers still sends the message once, and does not jam a later message in the same chat', async () => {
  const f = fakeRelay({ readMs: 20 });
  f.deps.chatModels = () => new Promise(() => undefined);
  const command = relayCommand(f.deps);
  const first = command.execute({ sessionID: 'ses-1', prompt: typed, delivery: 'steer' } as never);
  assert.equal(await settles(first, 200), true, 'the first call must give up and send, not hang');
  const second = command.execute({ sessionID: 'ses-1', prompt: { ...typed, text: 'second' }, delivery: 'steer' } as never);
  assert.equal(await settles(second, 200), true, 'a later call in the same chat must not be jammed by the first');
  assert.deepEqual(prompts(f).map(p => (p as { text: string }).text), ['fix the login test', 'second']);
  assert.match((await last(f)).note!, /did not answer within 0\.02 seconds/);
});

test('a switch, the review rules or a record that OpenCode never answers does not hold the message, and the note says what', async () => {
  const review = { decision: { choice: 'review', confidence: 0.9 } }, late = 'no answer within 0.05 seconds';
  for (const [hang, note, options] of [['switchAgent', `agent not switched: ${late}`, {}], ['switchModel', `model not switched: ${late}`, {}], ['put', `review rules not set: ${late}`, review], ['remove', null, {}]] as const) {
    const f = fakeRelay({ readMs: 50, hang: [hang], ...options });
    assert.equal(await settles(run(f), 1000), true, hang);
    assert.deepEqual(prompts(f), sent, hang); assert.equal((await last(f)).note, note);
  }
  const stuck = fakeRelay({ hang: ['switchModel'], readMs: 50 }); await run(stuck);
  assert.equal((await last(stuck)).model, null, 'nobody confirmed the switch, so the record does not claim it');
});

test('a send that OpenCode never confirms is not repeated, says that it may have gone, and does not jam the chat', async () => {
  const f = fakeRelay({ hang: ['prompt'], waitMs: 50 }), command = relayCommand(f.deps), go = (text: string) => command.execute({ sessionID: 'ses-1', prompt: { ...typed, text }, delivery: 'steer' } as never);
  const first = go('first'); first.catch(() => undefined);
  assert.equal(await settles(first, 1000), true);
  await assert.rejects(first, /did not confirm the message within 0\.05 seconds\. It may still arrive, so look in the chat before you send it again/);
  assert.match((await last(f)).note!, /OpenCode did not confirm the message/);
  const second = go('second'); second.catch(() => undefined);
  assert.equal(await settles(second, 1000), true);
  assert.deepEqual(prompts(f).map(p => (p as { text: string }).text), ['first', 'second'], 'each was sent once');
});

test('a failure of storage, the chat lookup or the model list still sends once, unchanged', async () => {
  for (const [fail, note] of [[{ storageGet: new Error('storage offline') }, null], [{ get: new Error('no such chat') }, /the chat could not be read: no such chat/], [{ models: new Error('list failed') }, /the model list could not be read: list failed/], [{ storageSet: new Error('disk full') }, null], [{ remove: new Error('no') }, null]] as const) {
    const f = fakeRelay({ fail }); await run(f);
    assert.deepEqual(prompts(f), sent);
    if (note) { assert.deepEqual(switches(f), []); assert.match((await last(f)).note!, note); }
  }
  const offline = fakeRelay({ fail: { storageGet: new Error('storage offline') } }); await run(offline);
  assert.deepEqual([switches(offline), names(offline).includes('decisions')], [[], false], 'with no settings nothing is decided or switched');
  const quiet = fakeRelay({ fail: { remove: new Error('no entry') } }); await run(quiet);
  assert.equal((await last(quiet)).note, null, 'a failed remove is not reported');
});

test("the decider gets the text, whether the chat's agent can change files, and the names and sizes of the files; the record holds no message text and no file name", async () => {
  const f = fakeRelay(); await run(f);
  const request = JSON.stringify(input(f, 'decisions'));
  assert.match(request, /fix the login test/);
  assert.equal(asked(f), 'Before this message the chat was on a read-only agent, which explains and plans and cannot change files. Attached files: a.txt (2 kB). Attached pictures: 0.');
  assert.equal(/file:\/\/|\/repo|@a\.txt|\busual\b|\bexec\b|#high/.test(request), false, 'no address, no folder, no model name');
  assert.deepEqual(input(f, 'decisions').questions.map((question: { name: string }) => question.name), ['mode'], 'one model in each mode: nothing to choose');
  const record = await last(f);
  assert.deepEqual(Object.keys(record).sort(), ['at', 'confidence', 'costUsd', 'fit', 'from', 'kind', 'messageID', 'mode', 'model', 'ms', 'note', 'reply', 'sessionID', 'start']);
  assert.deepEqual([record.messageID, record.reply], ['msg-sent', null], 'the id of the message that was sent, so that what its reply took can be read later');
  assert.deepEqual([record.kind, record.sessionID, record.mode, record.model, record.confidence, record.fit, record.costUsd, record.note], ['chat', 'ses-1', 'execute', 'p/exec#high', 0.98, null, '0', null]);
  assert.equal(/login|a\.txt/.test(JSON.stringify(record)), false);
});

test('in a mode with several models the line the decider chose picks the model', async () => {
  const settings = execute(entry('exec', 'high', 'small, clear changes'), entry('usual', null, 'large changes across many files'), entry('eyes'));
  const f = fakeRelay({ settings, chat: { model: { providerID: 'p', id: 'plan' } }, decision: { choice: 'execute', confidence: 0.9, lines: { execute: { choice: '2', confidence: 0.8 } } } }); await run(f);
  const question = input(f, 'decisions').questions[1];
  assert.deepEqual([question.name, question.choices], ['execute_line', [{ value: '1', description: 'small, clear changes' }, { value: '2', description: 'large changes across many files' }, { value: 'none', description: 'None of these fits clearly.' }]]);
  assert.deepEqual(input(f, 'switchModel').model, { providerID: 'p', id: 'usual' });
  const record = await last(f);
  assert.deepEqual([record.mode, record.model, record.fit, record.note], ['execute', 'p/usual', 0.8, null]);
});

test("the decider is told the end of the chat's last reply, with the home folder as ~", async () => {
  const messages = [{ type: 'user', id: 'm1', text: 'plan it' }, { type: 'assistant', content: [{ type: 'reasoning', text: 'thinking aloud' }, { type: 'text', text: `Plan: change ${homedir()}\\relay-bench\\wordy.py only.` }] }];
  const f = fakeRelay({ messages, settings: execute(entry('exec', 'high', 'small, clear changes'), entry('usual', null, 'large changes across many files')) }); await run(f);
  const text = input(f, 'decisions').input[0].text as string;
  assert.ok(text.includes('The end of the chat\'s last reply: "Plan: change ~\\relay-bench\\wordy.py only."'), text);
  assert.equal(text.toLowerCase().includes(homedir().toLowerCase()), false);
  assert.equal(text.includes('thinking aloud'), false);
});

test('when the chat cannot be read in time, the decider is asked without the reply, and the message still goes once', async () => {
  const f = fakeRelay({ messages: 'never' }); await run(f);
  assert.equal((input(f, 'decisions').input[0].text as string).includes('last reply'), false);
  assert.deepEqual(prompts(f), sent);
});

test('when no line fits, the first model of the list is used, whatever model the chat is on', async () => {
  const settings = execute(entry('exec', 'high', 'small, clear changes'), entry('usual', null, 'large changes across many files'));
  const decision = { choice: 'execute', confidence: 0.9, lines: { execute: { choice: 'none', confidence: 0.9 } } };
  const listed = fakeRelay({ settings, decision }); await run(listed);          // the chat is on p/usual, the list's second model
  assert.deepEqual(input(listed, 'switchModel').model, { providerID: 'p', id: 'exec', variant: 'high' });
  assert.deepEqual([(await last(listed)).model, (await last(listed)).note], ['p/exec#high', 'no line fits clearly, so the first model is picked']);
  const moves = fakeRelay({ settings, decision, chat: { model: { providerID: 'p', id: 'plan' } } }); await run(moves);
  assert.deepEqual(input(moves, 'switchModel').model, { providerID: 'p', id: 'exec', variant: 'high' });
  assert.equal((await last(moves)).note, 'no line fits clearly, so the first model is picked');
  const silent = fakeRelay({ settings, decision: { choice: 'execute', confidence: 0.9 } }); await run(silent);
  assert.equal((await last(silent)).note, 'no answer about the lines, so the first model is picked');
});

test('files that do not fit leave a model out; a size that cannot be read counts as nothing, and reading gives up after its limit', async () => {
  const settings = execute(entry('small'), entry('exec', 'high'));
  const big = fakeRelay({ settings, sizes: { 'file:///repo/a.txt': 8000 } }); await run(big);       // about 2,000 tokens; p/small holds 1,000
  assert.deepEqual(input(big, 'switchModel').model, { providerID: 'p', id: 'exec', variant: 'high' });
  assert.match(asked(big), /a\.txt \(8 kB\)/);
  const only = fakeRelay({ settings: execute(entry('small')), sizes: { 'file:///repo/a.txt': 8000 } }); await run(only);
  assert.deepEqual([switches(only), (await last(only)).note], [[], 'the attached files are too big for every chosen Execute model']);
  for (const size of [null, new Error('no such file'), 'never'] as const) {
    const started = Date.now(), f = fakeRelay({ settings, sizes: { 'file:///repo/a.txt': size }, sizeMs: 30 }); await run(f);
    assert.deepEqual(input(f, 'switchModel').model, { providerID: 'p', id: 'small' }, String(size));
    assert.match(asked(f), /a\.txt \(size unknown\)/);
    assert.deepEqual(prompts(f), sent); assert.ok(Date.now() - started < 1000);
  }
});

test('a file with no name is named by the last part of its address, never by its content or by what follows a ? or #', async () => {
  const f = fakeRelay(); await run(f, { ...typed, files: [{ uri: 'file:///repo/src/notes.md' }, {}, { uri: 'data:text/plain;base64,SGVsbG8=' }, { uri: 'https://example.test/docs/guide.md?token=hidden#top' }] });
  assert.match(asked(f), /Attached files: notes\.md \(2 kB\), file \(size unknown\), file \(2 kB\), guide\.md \(2 kB\)\./);
  assert.equal(/SGVsbG8|hidden|example\.test/.test(JSON.stringify(input(f, 'decisions'))), false);
});

test('only a file on this machine is sized: an address that names another machine is never opened', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'relay-size-')), file = join(folder, 'five.txt');
  try {
    writeFileSync(file, 'hello');
    assert.equal(await fileSize(pathToFileURL(file).href), 5);
    assert.equal(localPath(pathToFileURL(file).href), file);
    for (const uri of ['file://server/share/a.txt', 'https://example.test/a.txt', 'data:text/plain,hi', 'not an address', '']) { assert.equal(localPath(uri), null, uri); assert.equal(await fileSize(uri), null, uri); }
    await assert.rejects(fileSize(pathToFileURL(join(folder, 'missing.txt')).href));
  } finally { rmSync(folder, { recursive: true, force: true }); }
});

// Stay or go, and the whole chat must fit. `p/usual` and `p/exec` get the prices of the worked example in the cost report (section 4.2): $4 / $20 and $2 / $10.
const cost = (input: string, output: string, read: string, write: string) => ({ inputPerMillion: input, outputPerMillion: output, cacheReadPerMillion: read, cacheWritePerMillion: write, tiered: false, steps: [] });
const pricedModels = fakeModels.map(model => model.id === 'usual' ? { ...model, cost: cost('4', '20', '0.2', '5') } : model.id === 'exec' ? { ...model, cost: cost('2', '10', '0.1', '2.5') } : model);
/** A chat whose one answer, from p/usual a minute ago, read and wrote `tokens` in all. */
const chatOf = (tokens: number) => [{ id: 'u1', type: 'user', time: { created: Date.now() - 65_000 } }, { id: 'a1', type: 'assistant', time: { created: Date.now() - 64_000, completed: Date.now() - 60_000 }, model: { providerID: 'p', id: 'usual', variant: 'default' }, tokens: { input: 1000, output: 500, reasoning: 0, cache: { read: tokens - 1500, write: 0 } } }];
const stepDown = { settings: execute(entry('usual', null, 'large changes across many files'), entry('exec', 'high', 'small, clear changes')), models: pricedModels, decision: { choice: 'execute', confidence: 0.9, lines: { execute: { choice: '2', confidence: 0.8 } } } };

test("a step down that does not pay leaves the chat on its model for this message; the agent still changes and the message is sent once", async () => {
  const f = fakeRelay({ ...stepDown, messages: chatOf(60_000) }); await run(f);
  assert.deepEqual(switches(f), ['switchAgent', 'remove'], 'no model switch');
  assert.deepEqual(prompts(f), sent);
  const record = await last(f);
  assert.deepEqual([record.mode, record.model, record.fit, record.note], ['execute', 'p/usual', null, "moving this chat to p/exec#high would cost about $0.14 to read it again and save about $0.09 over 6 requests, so the chat's model stays"]);
  assert.deepEqual(input(f, 'context'), { sessionID: 'ses-1' });
  assert.equal(names(f).filter(name => name === 'decisions').length, 1, 'the check is arithmetic: no second model request');
});

test('a step down that pays is made, and the usual number of requests comes from the records', async () => {
  const short = fakeRelay({ ...stepDown, messages: chatOf(10_000) }); await run(short);
  assert.deepEqual(switches(short), ['switchAgent', 'switchModel', 'remove']);
  assert.deepEqual([(await last(short)).model, (await last(short)).note], ['p/exec#high', null]);
  const took = (requests: number) => ({ at: 'earlier', sessionID: 'ses-0', kind: 'chat', mode: 'execute', confidence: 0.9, fit: 0.8, model: 'p/exec#high', ms: 100, costUsd: '0', note: null, messageID: 'm', reply: { requests, fresh: 0, cached: 0, costUsd: null, seconds: null } });
  const busy = fakeRelay({ ...stepDown, messages: chatOf(36_000) }); busy.data.set('relay/decisions', [took(18), took(30), took(4)]); await run(busy);
  assert.deepEqual([(await last(busy)).model, (await last(busy)).note], ['p/exec#high', null], '18 requests pay where 6 would not');
  const quiet = fakeRelay({ ...stepDown, messages: chatOf(36_000) }); await run(quiet);
  assert.equal((await last(quiet)).model, 'p/usual');
});

test('a chat is not moved to a model it does not fit', async () => {
  const settings = execute(entry('small', null, 'tiny edits'), entry('exec', 'high', 'everything else'));
  const f = fakeRelay({ settings, messages: chatOf(5000) }); await run(f);
  assert.deepEqual(input(f, 'decisions').questions.map((question: { name: string }) => question.name), ['mode'], 'one model is left, so no line is asked about');
  assert.deepEqual(input(f, 'switchModel').model, { providerID: 'p', id: 'exec', variant: 'high' });
  const none = fakeRelay({ settings: execute(entry('small')), messages: chatOf(5000) }); await run(none);
  assert.deepEqual(switches(none), []);
  assert.deepEqual(prompts(none), sent, 'the message still goes out once, unchanged');
  assert.deepEqual([(await last(none)).model, (await last(none)).note], [null, 'this chat is too long for every chosen Execute model']);
});

test("when the chat's messages cannot be read, or take too long, the line is followed and the note says the cost was not checked", async () => {
  for (const [label, options] of [['fails', { fail: { context: new Error('no such chat') } }], ['never answers', { messages: 'never', readMs: 80 }]] as const) {
    const f = fakeRelay({ ...stepDown, ...options }); await run(f);
    assert.deepEqual(switches(f), ['switchAgent', 'switchModel', 'remove'], label);
    assert.deepEqual([(await last(f)).model, (await last(f)).note], ['p/exec#high', "the chat's size could not be read, so no cost check"], label);
    assert.deepEqual(prompts(f), sent, label);
  }
});

const priced = (id: string, input: string, output: string) => { const base = fakeModels.find(model => model.id === 'exec')!; return { ...base, id, name: id, cost: { ...base.cost, inputPerMillion: input, outputPerMillion: output } }; };
const twoForExecute = { settings: { modes: { plan: [entry('plan')], execute: [entry('flash', 'high'), entry('kimi', 'high')], review: [entry('review')] } }, models: [...fakeModels, priced('flash', '0.15', '0.5'), priced('kimi', '2', '10')] };
const bigWork = { choice: 'execute', confidence: 0.98, sizes: { execute: { choice: 'big', confidence: 0.9 } } };

test('a mode with no lines is asked its size, and big work moves the chat to the strongest', async () => {
  const f = fakeRelay({ ...twoForExecute, stored: { 'relay/intelligence': { fetchedAt: '2020-01-01T00:00:00.000Z', rows: [['kimi', 'moonshot/kimi', 60], ['flash', 'z-ai/flash', 30]] } }, decision: bigWork });
  await run(f);
  assert.ok(input(f, 'decisions').questions.some((question: { name: string }) => question.name === 'execute_size'));
  assert.deepEqual(f.calls.filter(call => call.name === 'switchModel').at(-1)?.input, { sessionID: 'ses-1', model: { providerID: 'p', id: 'kimi', variant: 'high' } });
  assert.equal(names(f).filter(name => name === 'prompt').length, 1);
  assert.equal((await last(f)).note, 'big work, so the highest index');
});

test('late stored copies leave the message to the first model, with the note', async () => {
  const f = fakeRelay({ ...twoForExecute, stored: { 'relay/intelligence': 'never' }, readMs: 400, decision: bigWork });
  await run(f);
  assert.ok(!input(f, 'decisions').questions.some((question: { name: string }) => question.name === 'execute_size'), 'nothing to rank, so no size is asked');
  const record = await last(f);
  assert.match(record.note ?? '', /the index and prices could not be read in time, so the first model is picked/);
  assert.equal(record.model, 'p/flash#high');
  assert.equal(names(f).filter(name => name === 'prompt').length, 1);
});

const startSets = (f: Fake) => f.calls.filter(call => call.name === 'storageSet' && call.input === 'relay/start/ses-1').length;

test("a move keeps the model the chat was on, and the chat's start model is written once", async () => {
  let asks = 0;
  const f = fakeRelay({ decision: () => (asks++ === 0 ? { choice: 'execute', confidence: 0.98 } : { choice: 'plan', confidence: 0.98 }) });
  await run(f);
  const first = await last(f);
  assert.deepEqual([first.from, first.model, first.start], ['p/usual', 'p/exec#high', 'p/usual']);
  assert.equal(f.data.get('relay/start/ses-1'), 'p/usual');
  await run(f);
  const second = await last(f);
  assert.deepEqual([second.from, second.model, second.start], ['p/exec#high', 'p/plan', 'p/usual']);
  assert.equal(startSets(f), 1);
});

test('a message that keeps the model records where the chat was and writes no start', async () => {
  const f = fakeRelay({ chat: { agent: 'build', model: { providerID: 'p', id: 'exec', variant: 'high' } } });
  await run(f);
  const record = await last(f);
  assert.deepEqual([record.from, record.start], ['p/exec#high', null]);
  assert.equal(startSets(f), 0);
});

test('a start read that hangs leaves the start unknown and writes nothing; the message is sent once', async () => {
  const f = fakeRelay({ stored: { 'relay/start/ses-1': 'never' }, readMs: 200 });
  await run(f);
  assert.deepEqual(prompts(f), sent);
  assert.equal((await last(f)).start, null);
  assert.equal(startSets(f), 0);
});

test('a failing storage write still sends the message once', async () => {
  const f = fakeRelay({ fail: { storageSet: new Error('disk full') } });
  await run(f);
  assert.deepEqual(prompts(f), sent);
});

// Last on purpose: a write that never finishes holds Relay's storage queue for five seconds.
test("a record that is never saved does not jam the chat's next /relay message", async () => {
  const f = fakeRelay({ readMs: 50, hang: ['storageSet'] });
  assert.equal(await settles(run(f), 1000), true);
  assert.deepEqual(prompts(f), sent);
});
