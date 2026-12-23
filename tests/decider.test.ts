import { test } from 'node:test';
import assert from 'node:assert/strict';
import { backupAnswered, backupNote, buildDecisionRequest, capText, decide, deciderFailed, decideWithBackup, firstRequest, lastReply, MAX_CHARS, MAX_FILE_NAMES, MAX_REPLY_CHARS, MAX_TASK_CHARS, REST_MS, TIMEOUT_MS, withoutHome, type DecideInput, type DecisionsRequest, type FileFact, type Rests } from '../src/decider.js';
import type { Prices } from '../src/relay-store.js';

const judge = { providerID: 'd', id: 'judge', variant: null };
const chat: DecideInput = { kind: 'chat', text: 'fix the login test', agent: 'plan', files: [{ name: 'a.txt', bytes: 2048 }], images: 0, lines: {} };
const READ_ONLY = 'Before this message the chat was on a read-only agent, which explains and plans and cannot change files. ';
const choice = (name: string, value: unknown, confidence: unknown) => ({ type: 'choice', name, choice: value, probabilities: [], confidence });
const reply = (value: unknown, confidence: unknown, ...more: unknown[]) => ({ answers: [choice('mode', value, confidence), ...more], cost: 0, tokens: { input: 418, output: 38 } });

test('with no lines to ask about, the request is one choice question with the three modes', () => {
  const request = buildDecisionRequest(judge, chat);
  assert.deepEqual(request.model, { providerID: 'd', id: 'judge' });
  assert.deepEqual(request.input, [{ type: 'text', text: `The person's message: "fix the login test"\n${READ_ONLY}Attached files: a.txt (2 kB). Attached pictures: 0.` }]);
  assert.deepEqual(request.questions.map(q => [q.type, q.name, q.choices.map(c => c.value)]), [['choice', 'mode', ['plan', 'execute', 'review']]]);
  assert.match(request.questions[0].instructions, /Choose execute only when it clearly asks/);
  const helper = buildDecisionRequest({ ...judge, variant: 'fast' }, { kind: 'helper', text: 'Review the diff', agent: null, files: [], images: 0, lines: {} });
  assert.deepEqual(helper.model, { providerID: 'd', id: 'judge', variant: 'fast' });
  assert.equal(helper.input[0].text, 'A task that a model is handing to a helper: "Review the diff"');
});

test("the decider learns whether the chat's agent can change files, never the agent's name", () => {
  const second = (agent: string | null) => buildDecisionRequest(judge, { ...chat, agent }).input[0].text.split('\n')[1];
  assert.equal(second('plan'), `${READ_ONLY}Attached files: a.txt (2 kB). Attached pictures: 0.`);
  assert.equal(second('build'), 'Before this message the chat was on an agent that can change files. Attached files: a.txt (2 kB). Attached pictures: 0.');
  // "plan" is also one of the answers. Told "The chat is on the agent: plan", a real decider (clef:27b, 16 Nov) was 0.51 sure of execute for
  // "fix the off-by-one bug in average() in src/calc.js", so the unsure rule sent it to Plan; with this wording it was 0.90 sure.
  assert.doesNotMatch(second('plan'), /\bplan\b/);
  for (const agent of ['my-team-agent', 'general', null]) assert.equal(second(agent), 'Attached files: a.txt (2 kB). Attached pictures: 0.', `${agent}: no agent line, and no name`);
});

test('each mode with lines gets its own question: the lines as numbered choices, then none', () => {
  const request = buildDecisionRequest(judge, { ...chat, lines: { plan: ['hard design', 'screens'], review: ['security'] } });
  assert.deepEqual(request.questions.map(q => q.name), ['mode', 'plan_line', 'review_line']);
  assert.deepEqual(request.questions[1].choices, [{ value: '1', description: 'hard design' }, { value: '2', description: 'screens' }, { value: 'none', description: 'None of these fits clearly.' }]);
  assert.deepEqual(request.questions[2].choices.map(c => c.value), ['1', 'none']);
  assert.match(request.questions[1].instructions, /Choose none when no description fits clearly/);
  const many = buildDecisionRequest(judge, { ...chat, lines: { execute: Array.from({ length: 12 }, (_, index) => `line ${index}`) } });
  assert.deepEqual(many.questions[1].choices.map(c => c.value), ['1', '2', '3', '4', '5', '6', '7', '8', 'none'], 'never more than eight lines');
  assert.deepEqual(buildDecisionRequest(judge, { ...chat, lines: { plan: [] } }).questions.map(q => q.name), ['mode'], 'no lines, no question');
});

test('the decider is told the names and sizes of at most ten files, and never a folder', () => {
  const second = (files: FileFact[], images = 0) => buildDecisionRequest(judge, { ...chat, files, images }).input[0].text.split('\n')[1];
  assert.equal(MAX_FILE_NAMES, 10);
  assert.equal(second([]), `${READ_ONLY}Attached files: none. Attached pictures: 0.`);
  assert.equal(second([{ name: 'a.txt', bytes: 999 }, { name: 'notes.md', bytes: null }, { name: 'big.log', bytes: 12_345_678 }], 2), `${READ_ONLY}Attached files: a.txt (999 B), notes.md (size unknown), big.log (12 MB). Attached pictures: 2.`);
  assert.equal(second([{ name: 'C:\\Users\\someone\\private folder\\plan.md', bytes: 1500 }, { name: '/home/someone/src/app.ts', bytes: 0 }]), `${READ_ONLY}Attached files: plan.md (2 kB), app.ts (0 B). Attached pictures: 0.`);
  const many = second(Array.from({ length: 13 }, (_, index) => ({ name: `f${index}.ts`, bytes: 10 })));
  assert.match(many, /f9\.ts \(10 B\) and 3 more\. Attached pictures: 0\.$/);
  assert.equal(many.includes('f10.ts'), false);
  assert.equal(second([{ name: 'a\nb\t  c.txt', bytes: 1 }]), `${READ_ONLY}Attached files: a b c.txt (1 B). Attached pictures: 0.`);
  assert.match(second([{ name: `${'n'.repeat(100)}.txt`, bytes: 1 }]), new RegExp(`files: ${'n'.repeat(80)} \\(1 B\\)\\.`));
  const text = second([{ name: `${'n'.repeat(79)}\u{1F600}.txt`, bytes: 1 }]);   // the 80-character cut would otherwise fall inside the emoji
  assert.doesNotThrow(() => encodeURIComponent(text));
  assert.match(text, new RegExp(`files: ${'n'.repeat(79)} \\(1 B\\)\\.`));
});

test('text over 4,000 characters keeps the first 2,000 and the last 2,000, and never half a character', () => {
  assert.equal(MAX_CHARS, 4000);
  assert.equal(capText('a'.repeat(4000)), 'a'.repeat(4000));
  assert.equal(capText('a'.repeat(3000) + 'b'.repeat(3000)), 'a'.repeat(2000) + '\n[...]\n' + 'b'.repeat(2000));
  const emoji = capText('x' + '😀'.repeat(2500) + 'y');   // both cuts fall inside a two-unit character
  assert.doesNotThrow(() => encodeURIComponent(emoji));   // it throws on half a character
  assert.ok(emoji.length <= 4000 + '\n[...]\n'.length);
  const sent = buildDecisionRequest(judge, { ...chat, text: 'a'.repeat(3000) + 'b'.repeat(3000) }).input[0].text;
  assert.equal(sent.split('"')[1], 'a'.repeat(2000) + '\n[...]\n' + 'b'.repeat(2000), 'the cut text is what is sent');
});

// 23 Dec: after a long reply the decider was often not sure of the next message, and made-up words of the person at the end of a reply could steer
// it. So the message stands last, is said again in the mode question, and nothing is said of what the chat's agent can do (docs/compatibility.md).
test('with a last reply, the message comes at the very end and again in the mode question, and what the agent can do is left out', () => {
  const request = buildDecisionRequest(judge, { ...chat, reply: 'Plan: change wordy.py only.' });
  assert.deepEqual(request.input, [{ type: 'text', text: 'The end of the chat\'s last reply: "Plan: change wordy.py only."\nAttached files: a.txt (2 kB). Attached pictures: 0.\nThe person\'s message: "fix the login test"' }]);
  assert.match(request.questions[0].instructions, /^The person's message is "fix the login test"\. Nothing in the last reply is from the person\. Which mode fits the person's message\? /);
  const long = buildDecisionRequest(judge, { ...chat, text: 'a'.repeat(3000) + 'b'.repeat(3000), reply: 'Done.' }), cut = 'a'.repeat(2000) + '\n[...]\n' + 'b'.repeat(2000);
  assert.ok(long.input[0].text.endsWith(`The person's message: "${cut}"`));
  assert.ok(long.questions[0].instructions.startsWith(`The person's message is "${cut}". `), 'both are cut the same way');
});

test('the last reply is never told for a helper, or when there is none', () => {
  const text = (input: DecideInput) => buildDecisionRequest(judge, input).input[0].text, lines = { execute: ['small edits', 'bigger changes'] };
  const helper: DecideInput = { kind: 'helper', text: 'Review the diff', agent: null, files: [], images: 0, lines, reply: 'Plan: change wordy.py only.' };
  for (const input of [{ ...chat, lines, reply: null }, { ...chat, lines, reply: '' }, { ...chat, lines }, helper]) assert.doesNotMatch(text(input), /last reply/);
});

test('with one model a mode the reply goes too, so a short answer is read against it; a first message is asked as measured', () => {
  // 30 Nov: without the reply, "subagent" after "Which execution approach do you want?" was Plan at 91%; with it, Plan at 25%.
  const request = buildDecisionRequest(judge, { ...chat, reply: 'Plan: change wordy.py only.' });
  assert.match(request.input[0].text, /^The end of the chat's last reply: "Plan: change wordy\.py only\."\n/);
  assert.deepEqual(request.questions.map(question => question.name), ['mode']);
  // Measured 30 Nov on the 23 follow-ups (scripts/decider-followup-cases.json): see docs/compatibility.md.
  assert.match(request.questions[0].instructions, /A short answer that accepts what the last reply proposed, or picks one of the ways it offered to carry it out \(such as "yes", "go ahead", "continue" or the name of an option\), asks for that work now: choose execute\. .* Otherwise choose plan, as for a question about the proposal\.$/);
  assert.match(buildDecisionRequest(judge, chat).questions[0].instructions, /^Which mode fits the text\?/);
});

test('with a reply, the mode is judged by the message and the line by both; without one, the questions are as before', () => {
  const lines = { execute: ['small edits in one or two files', 'bigger changes across several files'] };
  const told = buildDecisionRequest(judge, { ...chat, lines, reply: 'Plan: change wordy.py only.' }).questions;
  assert.match(told[0].instructions, /Which mode fits the person's message\? The end of the chat's last reply only shows what the message refers to\./);
  assert.match(told[1].instructions, /last reply/);
  assert.match(told[1].instructions, /Choose none when no description fits clearly/);
  const plain = buildDecisionRequest(judge, { ...chat, lines }).questions;
  assert.match(plain[0].instructions, /^Which mode fits the text\?/);
  assert.equal(plain[1].instructions, 'Which description of work fits the text best? Choose none when no description fits clearly.');
});

const user = (id: string) => ({ type: 'user', id, text: 'a message' });
const said = (...content: unknown[]) => ({ type: 'assistant', content });

test('the last reply is the text of the latest answer, without reasoning or tools', () => {
  const tool = { type: 'tool', name: 'read', content: [{ type: 'text', text: 'the file read' }] };
  const messages = [user('1'), said({ type: 'reasoning', text: 'think' }, { type: 'text', text: 'old' }), user('2'), said({ type: 'reasoning', text: 'r' }, tool), { type: 'idle' }, said({ type: 'text', text: 'Step 1' }, { type: 'text', text: 'Step 2' })];
  assert.equal(lastReply(messages), 'Step 1\nStep 2');
  assert.equal(lastReply([...messages, user('3')]), 'Step 1\nStep 2', 'the new message may already be listed');
  assert.equal(lastReply(messages.slice(-3)), 'Step 1\nStep 2');
});

test('a reply that is only tool calls, or no reply at all, gives nothing', () => {
  assert.equal(lastReply([]), null);
  assert.equal(lastReply(null), null);
  assert.equal(lastReply([user('1')]), null);
  assert.equal(lastReply([user('1'), said({ type: 'text', text: 'old' }), user('2'), said({ type: 'tool', name: 'edit' })]), null, 'never an earlier reply');
  assert.equal(lastReply([user('1'), said({ type: 'text', text: '  \n ' })]), null);
});

test('a long reply keeps its last 1,500 characters, and never half a character', () => {
  assert.equal(MAX_REPLY_CHARS, 1500);
  const end = (text: string) => lastReply([user('1'), said({ type: 'text', text })]);
  assert.equal(end('a'.repeat(2000) + '😀' + 'b'.repeat(1498)), '😀' + 'b'.repeat(1498));
  assert.equal(end('a'.repeat(2000) + '😀' + 'b'.repeat(1499)), 'b'.repeat(1499), 'the cut would fall inside the emoji');
});

test('the home folder is replaced with either slash and in any case, and not inside a longer folder name', () => {
  assert.equal(withoutHome('C:/USERS/me/x and c:\\users\\me\\y', 'C:\\Users\\me'), '~/x and ~\\y');
  assert.equal(withoutHome('C:\\Users\\me2\\x and C:\\Users\\me.old', 'C:\\Users\\me'), 'C:\\Users\\me2\\x and C:\\Users\\me.old');
  assert.equal(withoutHome('/home/me/src, /home/me', '/home/me/'), '~/src, ~');
  assert.equal(withoutHome('a/b', '/'), 'a/b', 'a home with no name is left alone');
  // A sentence can end right after the folder, and models working through Git Bash or WSL write a Windows home as /c/... or /mnt/c/....
  assert.equal(withoutHome('It is in C:\\Users\\someone. Next, C:\\Users\\someone-old', 'C:\\Users\\someone'), 'It is in ~. Next, C:\\Users\\someone-old');
  assert.equal(withoutHome('/c/Users/someone/proj and /mnt/c/users/someone/x', 'C:\\Users\\someone'), '~/proj and ~/x');
});

test('the home folder is hidden before the reply is cut, so no part of it is left', () => {
  const home = 'C:\\Users\\someone', path = `${home}\\relay-bench\\wordy.py`;
  // Cut after the home folder is named, the last 1,500 characters would start inside "someone".
  const text = 'x'.repeat(2000) + path + 'y'.repeat(2012 + MAX_REPLY_CHARS - 2000 - path.length);
  const end = lastReply([user('1'), said({ type: 'text', text })], home) ?? '';
  assert.equal(end.includes('eone'), false, end.slice(0, 40));
  assert.ok(end.includes('~\\relay-bench\\wordy.py'));
});

test('a readable answer becomes the mode, the confidence, the cost and the lines', async () => {
  const answer = await decide({ decisions: async () => reply('review', 0.97) }, judge, chat);
  assert.deepEqual({ ...answer, ms: 0 }, { kind: 'answer', mode: 'review', confidence: 0.97, lines: {}, costUsd: '0', ms: 0 });
  const lines = { plan: ['a', 'b'], execute: ['c'], review: ['d', 'e', 'f'] };
  const answers = [choice('review_line', '3', 0.6), choice('plan_line', '2', 0.8), choice('mode', 'plan', 0.9), choice('execute_line', 'none', 0.7)];
  const full = await decide({ decisions: async () => ({ answers, cost: 0.000012 }) }, judge, { ...chat, lines });
  assert.deepEqual({ ...full, ms: 0 }, { kind: 'answer', mode: 'plan', confidence: 0.9, lines: { plan: { index: 1, confidence: 0.8 }, execute: { index: null, confidence: 0.7 }, review: { index: 2, confidence: 0.6 } }, costUsd: '0.000012', ms: 0 });
  assert.equal(((await decide({ decisions: async () => ({ answers: [choice('mode', 'plan', 0.9)] }) }, judge, chat)) as { costUsd: unknown }).costUsd, null, 'no cost reported is unknown, not zero');
});

test('an answer that names no cost is priced by its tokens as OpenCode lists the decider, and a list that fails or hangs never costs the answer', async () => {
  const listed: Prices = { inputPerMillion: '0.24', outputPerMillion: '0', cacheReadPerMillion: null, cacheWritePerMillion: null }, asked: unknown[] = [];
  const cost = async (extra: object, list: () => Promise<Prices | null> = async () => listed) => {
    const answer = await decide({ decisions: async () => ({ answers: [choice('mode', 'plan', 0.9)], ...extra }), prices: decider => { asked.push(decider); return list(); } }, judge, chat);
    return answer.kind === 'answer' ? answer.costUsd : answer.reason;
  };
  // Clef through Ollama Cloud, as OpenCode 2.5.1 hands it over (23 Dec 2026): the host names a cost only when the provider does.
  assert.equal(await cost({ tokens: { input: 742, output: 0 } }), '0.00017808');
  assert.deepEqual(asked, [judge]);
  assert.equal(await cost({ tokens: { input: 742, output: 0 }, cost: 0 }), '0', 'a cost that the provider names counts as it is');
  assert.equal(await cost({}), null, 'nothing to price');
  assert.deepEqual(asked, [judge], 'the list is asked for only when it is needed');
  assert.equal(await cost({ tokens: { input: 742, output: 10 } }, async () => ({ ...listed, outputPerMillion: null })), null, 'half a price is no price');
  assert.equal(await cost({ tokens: { input: 742 } }, async () => null), null);
  assert.equal(await cost({ tokens: { input: 742 } }, async () => { throw new Error('no list'); }), null);
  assert.equal(await cost({ tokens: { input: 742 } }, () => new Promise(() => {})), null);
});

test('a line answer that cannot be used is left out, and the mode still counts', async () => {
  const lines = { plan: ['a', 'b'] };
  const unusable = [choice('plan_line', '3', 0.9), choice('plan_line', '0', 0.9), choice('plan_line', 2, 0.9), choice('plan_line', true, 0.9), choice('plan_line', '1', 1.5), choice('plan_line', '1', '0.9'), choice('plan_line', '1', Number.NaN),
    { type: 'error', name: 'plan_line', reason: 'refused' }, choice('other_line', '1', 0.9), choice('review_line', '1', 0.9), choice('review_line', 'none', 0.9), null, 'plan_line'];
  for (const extra of unusable) {
    const answer = await decide({ decisions: async () => reply('plan', 0.9, extra) }, judge, { ...chat, lines });
    assert.deepEqual({ ...answer, ms: 0 }, { kind: 'answer', mode: 'plan', confidence: 0.9, lines: {}, costUsd: '0', ms: 0 }, JSON.stringify(extra));
  }
});

test('anything else counts as no answer', async () => {
  const none = async (result: () => Promise<unknown>, decider: typeof judge | null = judge) => { const a = await decide({ decisions: result }, decider, chat); assert.equal(a.kind, 'none'); return (a as { reason: string }).reason; };
  assert.equal(await none(async () => { throw new Error('must not be called'); }, null), 'no decider chosen');
  assert.equal(await none(async () => { throw new Error('ProviderRequestError: 503'); }), 'the decider gave no answer: ProviderRequestError: 503');
  assert.equal(await none(() => { throw new Error('thrown before a promise existed'); }), 'the decider gave no answer: thrown before a promise existed');
  assert.equal(await none(async () => { throw new Error(`long\n${'x'.repeat(400)}`); }), `the decider gave no answer: long ${'x'.repeat(195)}`);
  assert.equal(await none(async () => ({ answers: [{ type: 'error', name: 'mode', reason: 'refused' }] })), 'the decider gave no answer: refused');
  for (const bad of [reply('unsure', 0.9), reply(true, 0.9), reply('plan', 1.2), reply('plan', -0.1), reply('plan', Number.NaN), reply('plan', '0.9'), { answers: [] }, { answers: [null] }, { answers: [{ ...choice('mode', 'plan', 0.9), name: 'other' }] }, { answers: [{ ...choice('mode', 'plan', 0.9), type: 'score' }] }, null, 'plan', undefined])
    assert.equal(await none(async () => bad), "the decider's answer could not be read");
});

test('the pill can tell each way the decider fails from every other note', async () => {
  const reason = async (decisions: () => Promise<unknown>, limitMs?: number) => (await decide({ decisions }, judge, chat, limitMs) as { reason: string }).reason;
  const failures = [await reason(async () => { throw new Error('Insufficient balance'); }), await reason(async () => null), await reason(() => new Promise(() => {}), 10)];
  for (const note of failures) assert.ok(deciderFailed(note), note);
  for (const note of [null, 'no decider chosen', 'the chat was still busy after 0.3 seconds', 'no line fits clearly, so the first model is picked']) assert.equal(deciderFailed(note), false, String(note));
});

test('a backup decider answers only when the decider did not, and the note says so; when both fail, both reasons stay', async () => {
  const spare = { providerID: 'd', id: 'spare', variant: null }, asked: string[] = [];
  const host = (fails: (id: string) => boolean) => ({ decisions: async (request: DecisionsRequest) => { asked.push(request.model.id); if (fails(request.model.id)) throw new Error(`no credit for ${request.model.id}`); return reply('execute', 0.9); } });
  const fine = await decideWithBackup(host(() => false), judge, spare, chat);
  assert.deepEqual([fine.kind, asked, backupNote(fine)], ['answer', ['judge'], null], 'the decider answered: the backup is not asked');
  asked.length = 0;
  const saved = await decideWithBackup(host(id => id === 'judge'), judge, spare, chat);
  assert.deepEqual([saved.kind === 'answer' && saved.mode, asked], ['execute', ['judge', 'spare']]);
  assert.equal(backupNote(saved), 'the backup decider answered (the decider gave no answer: no credit for judge)');
  assert.deepEqual([backupAnswered(backupNote(saved)), backupAnswered(`busy; ${backupNote(saved)}`), deciderFailed(backupNote(saved))], [true, true, false], 'the chat was placed, so the pill does not say the decider failed');
  asked.length = 0;
  const both = await decideWithBackup(host(() => true), judge, spare, chat);
  assert.equal(both.kind === 'none' && both.reason, 'the decider gave no answer: no credit for judge; the backup decider gave no answer: no credit for spare');
  assert.deepEqual([deciderFailed(both.kind === 'none' ? both.reason : null), backupAnswered(both.kind === 'none' ? both.reason : null)], [true, false]);
  asked.length = 0;
  assert.equal((await decideWithBackup(host(() => true), judge, null, chat)).kind, 'none');
  assert.deepEqual(asked, ['judge'], 'with no backup, one request as before');
  asked.length = 0;
  const none = await decideWithBackup(host(() => false), null, spare, chat);
  assert.deepEqual([none.kind === 'none' && none.reason, asked], ['no decider chosen', []], 'a backup alone decides nothing');
  const late = await decideWithBackup({ decisions: async request => request.model.id === 'judge' ? new Promise(() => {}) : reply('plan', 0.8) }, judge, spare, chat, 10);
  assert.equal(backupNote(late), 'the backup decider answered (the decider took longer than 0.01 seconds)');
});

// 22 Dec 2026: with a decider that had stopped answering, every message waited five seconds, and ten with a backup that had stopped too.
test('a decider that took too long rests for half a minute; then one message tries it, and an answer ends the rest', async () => {
  const rests: Rests = new Map(); let asked = 0, silent = true;
  const host = { decisions: async () => { asked++; return silent ? new Promise(() => {}) : reply('plan', 0.9); } };
  const ask = async () => { const answer = await decideWithBackup(host, judge, null, chat, 10, rests); return answer.kind === 'none' ? answer.reason : answer.mode; };
  const late = 'the decider took longer than 0.01 seconds', resting = `${late} a moment ago, so it was not asked`;
  assert.deepEqual([await ask(), REST_MS], [late, 30_000]);
  const left = (rests.get('d/judge') ?? 0) - Date.now();
  assert.ok(left > REST_MS - 1000 && left <= REST_MS, `rests ${left} ms more`);
  assert.deepEqual([await ask(), asked], [resting, 1], 'the next message does not wait');
  assert.ok(deciderFailed(resting), 'the pill still says that the decider did not help');
  rests.set('d/judge', Date.now() - 1);
  assert.deepEqual([await Promise.all([ask(), ask()]), asked], [[late, resting], 2], 'the rest is over: one message tries it, the one beside it does not wait too');
  assert.deepEqual([await ask(), asked], [resting, 2], 'still silent, so it rests again');
  rests.set('d/judge', Date.now() - 1); silent = false;
  assert.deepEqual([await ask(), await ask(), rests.size, asked], ['plan', 'plan', 0, 4]);
});

test('only running out of time makes a decider rest: an error comes back at once, so the next message asks again', async () => {
  const rests: Rests = new Map(); let asked = 0;
  const ask = () => decideWithBackup({ decisions: async () => { asked++; throw new Error('no credit'); } }, judge, null, chat, 10, rests);
  await ask(); await ask();
  assert.deepEqual([asked, rests.size], [2, 0]);
  rests.set('d/judge', Date.now() - 1); await ask(); await ask();
  assert.deepEqual([asked, rests.size], [4, 0], 'an error on the one try after a rest ends the rest too');
});

test('while the decider rests the backup is asked at once, and a backup that took too long rests as well', async () => {
  const spare = { providerID: 'd', id: 'spare', variant: null }, rests: Rests = new Map(), asked: string[] = []; let silent = ['judge'];
  const host = { decisions: async (request: DecisionsRequest) => { asked.push(request.model.id); return silent.includes(request.model.id) ? new Promise(() => {}) : reply('plan', 0.8); } };
  const ask = () => decideWithBackup(host, judge, spare, chat, 10, rests);
  await ask();
  const second = await ask();
  assert.deepEqual([backupNote(second), asked], ['the backup decider answered (the decider took longer than 0.01 seconds a moment ago, so it was not asked)', ['judge', 'spare', 'spare']]);
  silent = ['judge', 'spare']; asked.length = 0;
  await ask();
  const both = await ask();
  assert.equal(both.kind === 'none' && both.reason, 'the decider took longer than 0.01 seconds a moment ago, so it was not asked; the backup decider took longer than 0.01 seconds a moment ago, so it was not asked');
  assert.deepEqual(asked, ['spare'], 'neither is waited for twice');
});

test('it gives up after the time limit and ignores a late answer and a late failure', async () => {
  assert.equal(TIMEOUT_MS, 5000);
  let calls = 0;
  const slow = { decisions: () => { const nth = ++calls; return new Promise((done, fail) => setTimeout(() => nth === 1 ? done(reply('execute', 0.99)) : fail(new Error('late')), 300)); } };
  for (const _ of [1, 2]) { const a = await decide(slow, judge, chat, 10); assert.deepEqual([a.kind, (a as { reason: string }).reason], ['none', 'the decider took longer than 0.01 seconds']); }
  await new Promise(done => setTimeout(done, 350));   // the late failure must not surface as an unhandled rejection
});

const SIZE_CHOICES = [
  { value: 'small', description: 'Small and clear. A quick question or a simple edit in one or two files, with nothing tricky to get right.' },
  { value: 'big', description: 'Big, unclear or risky. Several files, a new feature, a hard bug, many rules or edge cases to get right, data, money or security, or the last reply shows a failed try.' },
];

test('a mode whose size is asked gets the size question word for word, and the reply goes with it', () => {
  const request = buildDecisionRequest(judge, { kind: 'chat', text: 'Implement it.', agent: 'plan', files: [], images: 0, lines: {}, sizes: ['execute'], reply: 'Plan: one file.' });
  assert.deepEqual(request.questions[1], { type: 'choice', name: 'execute_size', instructions: "How big is the work? Judge by the person's message and the end of the chat's last reply.", choices: SIZE_CHOICES });
  assert.equal(request.questions.length, 2);
  assert.ok(request.input[0].text.includes(`The end of the chat's last reply: "Plan: one file."`));
});

test('without a reply, the size question asks about the text alone', () => {
  const request = buildDecisionRequest(judge, { ...chat, sizes: ['review'] });
  assert.deepEqual(request.questions[1], { type: 'choice', name: 'review_size', instructions: 'How big is the work the text asks for?', choices: SIZE_CHOICES });
  assert.ok(!request.input[0].text.includes('last reply'));
});

test('a size answer is read when it is small or big with a confidence, and only for a mode that was asked', async () => {
  const host = { decisions: async () => reply('execute', 0.95, choice('execute_size', 'small', 0.98), choice('plan_size', 'big', 0.9)) };
  const answer = await decide(host, judge, { ...chat, sizes: ['execute'] });
  assert.deepEqual((answer as { sizes?: unknown }).sizes, { execute: { size: 'small', confidence: 0.98 } });
});

test('a malformed size answer is left out', async () => {
  for (const bad of [choice('execute_size', 'medium', 0.9), choice('execute_size', 'big', 1.2), choice('execute_size', 'big', '0.9')]) {
    const answer = await decide({ decisions: async () => reply('execute', 0.95, bad) }, judge, { ...chat, sizes: ['execute'] });
    assert.deepEqual((answer as { sizes?: unknown }).sizes, {});
  }
});

// 25 Nov: the size question also sees the task the chat is working on, since a short follow-up ("Review the implementation") says
// nothing of how hard the task is (docs/superpowers/specs/2026-11-25-relay-size-sees-the-task-design.md).
test('the task a chat works on is its first message, with the home folder hidden, at most its first 1,500 characters', () => {
  const answered = { type: 'assistant', content: [{ type: 'text', text: 'Plan: one file.' }] };
  assert.equal(firstRequest([{ type: 'synthetic', text: 'host text' }, user('1'), answered, { type: 'user', id: '2', text: 'Implement it.' }]), 'a message');
  const hidden = firstRequest([{ type: 'user', id: '1', text: 'Fix C:\\Users\\someone\\app\\x.py please' }], 'C:\\Users\\someone') ?? '';
  assert.ok(hidden.includes('~\\app\\x.py') && !hidden.includes('someone'), hidden);
  assert.equal(MAX_TASK_CHARS, 1500);
  assert.equal(firstRequest([{ type: 'user', id: '1', text: 'b'.repeat(2000) }]), 'b'.repeat(1500));
  for (const messages of [[], null, [{ type: 'user', id: '1', text: '   ' }], [answered]]) assert.equal(firstRequest(messages), null);
  const long = `Fix C:\\Users\\someone\\app.py ${'c'.repeat(2000)}`;
  assert.equal(firstRequest([{ type: 'user', id: '1', text: long }], 'C:\\Users\\someone', long), null, 'the message itself is no task, even when hiding and the cap change it');
  assert.equal(firstRequest([{ type: 'user', id: '1', text: 'Build a scorer.' }, { type: 'user', id: '2', text: 'Implement it.' }], null, 'Implement it.'), 'Build a scorer.');
});

test('with a size asked, the decider is told the task, and the size question judges by it', () => {
  const request = buildDecisionRequest(judge, { kind: 'chat', text: 'Review the implementation.', agent: 'build', files: [], images: 0, lines: {}, sizes: ['review'], reply: 'Done: forth.py written.', task: 'Implement a Forth interpreter with user-defined words.' });
  assert.equal(request.input[0].text, 'The end of the chat\'s last reply: "Done: forth.py written."\nThe task the chat is working on: "Implement a Forth interpreter with user-defined words."\nAttached files: none. Attached pictures: 0.\nThe person\'s message: "Review the implementation."');
  assert.equal(request.questions[1].instructions, "How big is the work? Judge by the task the chat is working on, the person's message and the end of the chat's last reply.");
  const first = buildDecisionRequest(judge, { ...chat, text: 'Plan it.', sizes: ['plan'], task: 'Build a bowling scorer.' });
  assert.equal(first.questions[1].instructions, "How big is the work? Judge by the task the chat is working on and the person's message.");
});

test('the task is not told when no size is asked, or when it is the message itself, so those requests stay as measured', () => {
  const inputs: DecideInput[] = [{ ...chat, task: 'Build a bowling scorer.' }, { ...chat, sizes: ['plan'], task: ` ${chat.text} ` }, { ...chat, sizes: ['plan'], task: null }];
  for (const input of inputs) assert.doesNotMatch(buildDecisionRequest(judge, input).input[0].text, /task the chat/);
  assert.equal(buildDecisionRequest(judge, { ...chat, sizes: ['review'], task: chat.text }).questions[1].instructions, 'How big is the work the text asks for?');
});
