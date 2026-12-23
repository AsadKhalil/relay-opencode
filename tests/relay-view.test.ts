import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toldTo, borrowedNote, cheapestDecider, pinnedNote, relayUpdate, hintCell, hintText, priceTip, cheapestFirst, checksLine, contextLabel, indexTip, modelFacts, RELAY_VERSION, versionLabel, decisionLine, indexLabel, modelRows, nextEffort, noDeciderNote, pickerModel, pillView, priceCell, priceLabel, ownChoiceNote, ownChoicePart, privacyNote, recentLine, severalModelsHint, switchHint, tryLine, usageCells, usageText } from '../src/relay-view.js';
import type { UsageRow } from '../src/relay-store.js';
import { buildDecisionRequest, MAX_CHARS, MAX_FILE_NAMES, MAX_REPLY_CHARS } from '../src/decider.js';

const chat = { kind: 'chat' as const, mode: 'execute' as const, model: 'p/exec#high' as string | null, confidence: 0.98 as number | null, fit: null as number | null, ms: 150, note: null as string | null };

test("the update line follows OpenCode's plugin list: a fixed version, a newer one, up to date, or nothing", () => {
  const relay = (source: Record<string, unknown>) => [{ id: 'other', source: { type: 'package', target: 'other@latest', outdated: true } }, { id: 'relay-opencode', source: { type: 'package', ...source } }];
  assert.deepEqual(relayUpdate(relay({ target: 'relay-opencode@0.2.3', version: '0.2.3' })), { kind: 'pinned', target: 'relay-opencode@0.2.3', version: '0.2.3' });
  assert.deepEqual(relayUpdate(relay({ target: 'relay-opencode@0.3.0-beta.1' })), { kind: 'pinned', target: 'relay-opencode@0.3.0-beta.1', version: '0.3.0-beta.1' });
  assert.deepEqual(relayUpdate(relay({ target: 'relay-opencode@latest', version: '0.2.2', outdated: true })), { kind: 'outdated', target: 'relay-opencode@latest' });
  assert.deepEqual(relayUpdate(relay({ target: 'relay-opencode@latest', version: '0.2.3' })), { kind: 'current', target: 'relay-opencode@latest' });
  assert.deepEqual(relayUpdate(relay({ target: 'relay-opencode' })), { kind: 'current', target: 'relay-opencode' });
  assert.equal(relayUpdate([{ id: 'relay-opencode', source: { type: 'local' } }]), null, 'a folder install is updated where it lives');
  assert.equal(relayUpdate([]), null);
  const note = pinnedNote({ target: 'relay-opencode@0.2.3', version: '0.2.3' });
  for (const part of ['0.2.3', 'opencode plugin remove relay-opencode@0.2.3', 'opencode plugin add relay-opencode@latest']) assert.ok(note.includes(part), part);
});

test('a price is never called free', () => {
  assert.equal(priceLabel({ inputPerMillion: '0', outputPerMillion: '0', tiered: false }), '$0 or not listed');
  assert.equal(priceLabel({ inputPerMillion: null, outputPerMillion: null, tiered: false }), 'price not listed');
  assert.equal(priceLabel({ inputPerMillion: '0.24', outputPerMillion: '0', tiered: false }), '$0.24 in / $0 out per 1M tokens');
  assert.equal(priceLabel({ inputPerMillion: '1', outputPerMillion: null, tiered: true }), '$1 in / not listed out per 1M tokens (base tier)');
});

test('the last choice reads as one line', () => {
  assert.equal(decisionLine(undefined), 'No /relay message yet.');
  assert.equal(decisionLine(chat), 'Last choice: Execute, p/exec#high, 98% sure, 150 ms.');
  assert.equal(decisionLine({ ...chat, model: 'p/usual', confidence: 0.9, fit: 0.8 }), 'Last choice: Execute, p/usual, 90% sure, line fit 80%, 150 ms.');
  assert.equal(decisionLine({ ...chat, confidence: null }), 'Last choice: Execute, p/exec#high, 150 ms.');
  assert.equal(decisionLine({ ...chat, mode: 'plan', model: 'p/plan', confidence: 0.4, note: 'not sure, so Plan' }), 'Last choice: Plan, p/plan, 40% sure, 150 ms (not sure, so Plan).');
  assert.equal(decisionLine({ ...chat, mode: null, model: null, confidence: null, ms: 5000, note: 'the decider took longer than 5 seconds' }), 'Last choice: nothing switched (the decider took longer than 5 seconds).');
  assert.equal(decisionLine({ ...chat, model: null, note: 'no chosen Execute model takes pictures' }), 'Last choice: nothing switched (no chosen Execute model takes pictures).');
  assert.equal(decisionLine({ ...chat, kind: 'helper', mode: 'review', model: 'p/review', confidence: 0.95, ms: 160.4 }), 'Last choice (a helper): Review, p/review, 95% sure, 160 ms.');
  assert.equal(decisionLine({ ...chat, kind: 'helper', model: null, confidence: 0.9, note: 'not a check' }), 'Last choice (a helper): left as it was (not a check).');
});

test('a try in the test box reads as one line, with the cost', () => {
  assert.equal(tryLine({ mode: 'review', confidence: 0.97, model: 'p/m#high', fit: 0.8, ms: 150, costUsd: '0', note: null }), 'Review, p/m#high, 97% sure, line fit 80%, 150 ms, cost $0.');
  assert.equal(tryLine({ mode: 'plan', confidence: 0.4, model: null, fit: null, ms: 150, costUsd: null, note: 'not sure, so Plan; no model chosen for Plan' }), 'Plan, no model, 40% sure, 150 ms, cost not reported (not sure, so Plan; no model chosen for Plan).');
  assert.equal(tryLine({ mode: null, confidence: null, model: null, fit: null, ms: 5000, costUsd: null, note: 'the decider took longer than 5 seconds' }), 'No answer (the decider took longer than 5 seconds).');
});

test('the panel says what is sent to the decider and to whom, with the limits the decider really has', () => {
  assert.equal(privacyNote('opencode'), "To choose, Relay sends to opencode: your message text (at most 4,000 characters; twice in the request when the chat has a last reply), the end of the chat's last reply (at most 1,500 characters of its text, which may quote code or files, with your home folder as ~), the start of the chat's first message when Relay asks how big the work is (at most 1,500 characters, with your home folder as ~), the names and sizes of attached files (the first 10), how many pictures are attached, whether the chat's agent can change files (only when there is no last reply), and the lines you wrote above. Never the contents of attached files, pictures, the model's reasoning or tool output, other earlier messages, or model names, prices or scores. While a decider and a Review model are chosen, the task text of each helper that a model starts is sent the same way — written by the calling model, so it may itself quote code, files or earlier chat, and the person does not see it before it goes out.");
  assert.match(privacyNote(null), /^To choose, Relay sends to the decider's provider: your message text/);
  assert.match(privacyNote('opencode', 'ollama-cloud'), /and the lines you wrote above\. When the decider gives no answer, the same goes to ollama-cloud, for the backup decider\. Never the contents of attached files, pictures,/);
  assert.deepEqual([toldTo('opencode'), toldTo('opencode', 'opencode'), toldTo('opencode', 'ollama-cloud'), toldTo(null)], ['opencode', 'opencode', 'opencode and ollama-cloud', "the decider's provider"]);
  // Until 22 Dec 2026 the note said the reply went only when Relay must choose between models. It goes with one model a mode too.
  assert.match(JSON.stringify(buildDecisionRequest({ providerID: 'opencode', id: 'judge', variant: null }, { kind: 'chat', text: 'yes', agent: 'plan', files: [], images: 0, lines: {}, reply: 'Shall I go on?' })), /Shall I go on\?/);
  assert.deepEqual([MAX_CHARS, MAX_FILE_NAMES, MAX_REPLY_CHARS], [4000, 10, 1500]);
  // Everything the request carries is something the sentence names: the text, file names with sizes, a count of pictures, what the agent can do and the lines.
  const request = buildDecisionRequest({ providerID: 'opencode', id: 'judge', variant: null }, { kind: 'chat', text: 'fix the test', agent: 'build', files: [{ name: 'C:/home/me/notes.txt', bytes: 2048 }], images: 2, lines: { plan: ['deep design', 'quick questions'] } });
  assert.deepEqual(request.input, [{ type: 'text', text: 'The person\'s message: "fix the test"\nBefore this message the chat was on an agent that can change files. Attached files: notes.txt (2 kB). Attached pictures: 2.' }]);
  assert.deepEqual(request.questions.map(question => question.name), ['mode', 'plan_line']);
  assert.deepEqual(request.questions[1].choices.map(choice => choice.description), ['deep design', 'quick questions', 'None of these fits clearly.']);
  // With a reply, the one more thing is the reply the sentence names; the message then also stands in the question, and what the agent can do is left out.
  const replied = buildDecisionRequest({ providerID: 'opencode', id: 'judge', variant: null }, { kind: 'chat', text: 'fix the test', agent: 'build', files: [], images: 0, lines: { plan: ['deep design', 'quick questions'] }, reply: 'Plan: one file.' });
  assert.equal(replied.input[0].text, 'The end of the chat\'s last reply: "Plan: one file."\nAttached files: none. Attached pictures: 0.\nThe person\'s message: "fix the test"');
  assert.match(replied.questions[0].instructions, /^The person's message is "fix the test"\. /);
});

test('under a list of several models, the panel says the first model is the default when no line fits', () => {
  assert.equal(severalModelsHint, 'Several models: write a line for each and the decider follows your lines. Write none and Relay chooses by itself: the highest index for big, unclear or risky work, the cheapest for small, clear work. When it is not sure how big the work is, the highest index is used; when the decider gives no size, the first model in this list.');
});

test('the pill says whether every message in this chat goes through Relay, offers to turn it, and shows the last choice there', () => {
  assert.deepEqual(pillView({ on: false, last: null, decider: true }), { label: 'Relay off', tone: undefined, rows: [{ id: 'toggle', label: 'Turn Relay on for this chat' }, { id: 'last', label: 'No choice in this chat yet.' }] });
  const on = pillView({ on: true, last: chat, decider: true });
  assert.deepEqual([on.label, on.tone, on.rows[0].label, on.rows[1].label, on.rows[1].tone], ['Relay on', 'success', 'Turn Relay off for this chat', 'Last choice: Execute, p/exec#high, 98% sure, 150 ms.', undefined]);
  assert.equal(pillView({ on: true, last: { ...chat, model: null, note: 'the chat was still busy after 0.3 seconds' }, decider: true }).rows[1].tone, 'warning', 'nothing was switched');
});

test('the Modes tab says how to turn Relay on for every message in one chat', () => {
  assert.equal(switchHint, 'To send every message in one chat through Relay, type /relay on in that chat or use the Relay pill above its chat box; /relay off turns it off. In the terminal app, /relay on and /relay off work the same way, without the pill, and a model you pick yourself turns Relay off.');
});

test('the panel says whether helpers that check work get a Review model', () => {
  assert.equal(checksLine({ active: true, note: null }), 'Helpers that check work start on a Review model.');
  assert.equal(checksLine({ active: false, note: 'no decider chosen' }), "Helpers that check work keep the chat's model: no decider chosen.");
  assert.equal(checksLine({ active: false, note: null }), "Helpers that check work keep the chat's model: not set up.");
});

test('with no decider chosen the pill says that Relay switches nothing, and offers to open the panel', () => {
  const on = pillView({ on: true, last: null, decider: false });
  assert.deepEqual([on.label, on.icon, on.tone], ['Relay on · no decider', 'circle-exclamation', 'warning']);
  assert.deepEqual(on.rows.map(row => [row.id, row.tone ?? null]), [['toggle', null], ['decider', 'warning'], ['last', null]]);
  assert.equal(on.rows[1].label, 'No decider chosen, so Relay switches nothing. Open Relay to choose one.');
  const off = pillView({ on: false, last: null, decider: false });
  assert.deepEqual([off.label, off.icon, off.tone, off.rows[1].id], ['Relay off', undefined, undefined, 'decider'], 'switched off, the capsule stays quiet; the menu still says why /relay would switch nothing');
  assert.equal(pillView({ on: true, last: null, decider: true }).icon, undefined);
});

test('when the backup decider placed the last message, the pill says so and offers to open the panel', () => {
  const backed = { ...chat, note: 'the backup decider answered (the decider gave no answer: Insufficient balance)' };
  const on = pillView({ on: true, last: backed, decider: true });
  assert.deepEqual([on.label, on.icon, on.tone], ['Relay on · backup decider', 'circle-exclamation', 'warning']);
  assert.deepEqual(on.rows.map(row => [row.id, row.tone ?? null]), [['toggle', null], ['decider', 'warning'], ['last', null]]);
  assert.equal(on.rows[1].label, 'Your decider did not answer, so the backup decider placed the last message. Open Relay to fix your decider.');
  assert.equal(pillView({ on: true, last: chat, decider: true }).label, 'Relay on', 'a later answer from the decider clears it');
  const both = { ...chat, mode: null, confidence: null, model: null, note: 'the decider gave no answer: x; the backup decider gave no answer: y' };
  assert.equal(pillView({ on: true, last: both, decider: true }).label, 'Relay on · decider failed');
});

test('when the decider did not answer the chat\'s last message, the pill says so and offers to open the panel', () => {
  const failed = { ...chat, mode: null, confidence: null, model: null, note: 'the decider gave no answer: Insufficient balance' };
  const on = pillView({ on: true, last: failed, decider: true });
  assert.deepEqual([on.label, on.icon, on.tone], ['Relay on · decider failed', 'circle-exclamation', 'warning']);
  assert.deepEqual(on.rows.map(row => [row.id, row.tone ?? null]), [['toggle', null], ['decider', 'warning'], ['last', 'warning']]);
  assert.equal(on.rows[1].label, 'The decider did not answer the last message, so this chat stayed as it was. Open Relay to choose another one.');
  for (const note of ["the decider's answer could not be read", 'the decider took longer than 5 seconds', 'the chat could not be read; the decider gave no answer: x']) {
    assert.equal(pillView({ on: true, last: { ...failed, note }, decider: true }).label, 'Relay on · decider failed', note);
  }
  assert.equal(pillView({ on: true, last: { ...failed, note: 'the chat was still busy after 0.3 seconds' }, decider: true }).label, 'Relay on', 'a busy chat is not the decider failing');
  assert.equal(pillView({ on: true, last: chat, decider: true }).label, 'Relay on', 'a later answer clears it');
  const off = pillView({ on: false, last: failed, decider: true });
  assert.deepEqual([off.label, off.icon, off.tone, off.rows[1].id], ['Relay off', undefined, undefined, 'decider'], 'switched off, the capsule stays quiet; the menu still says why');
});

test('the panel warns, before anything else, when no decider is chosen', () => {
  assert.equal(noDeciderNote, "No decider chosen. Until you choose one below, /relay and Relay on send every message to the chat's current model without switching.");
});

test('a recent choice reads as one line, and says whether it was for a chat or a helper', () => {
  assert.equal(recentLine(chat), 'Chat: Execute, p/exec#high, 98% sure, 150 ms.');
  assert.equal(recentLine({ ...chat, kind: 'helper', mode: 'review', model: 'p/review', confidence: 0.92, ms: 342 }), 'Helper: Review, p/review, 92% sure, 342 ms.');
  assert.equal(recentLine({ ...chat, mode: null, model: null, confidence: null, note: 'no decider chosen' }), 'Chat: nothing switched (no decider chosen).');
  assert.equal(recentLine({ ...chat, kind: 'helper', model: null, note: 'not a check' }), 'Helper: left as it was (not a check).');
});

test('a recent choice says what its reply took, once that is known', () => {
  const prices = { inputPerMillion: '3' as string | null, outputPerMillion: '15' as string | null, cacheReadPerMillion: '0.3' as string | null, cacheWritePerMillion: '3.75' as string | null };
  const took = {
    requests: 14, fresh: 84_000, cached: 1200, costUsd: '0.21' as string | null, seconds: 9.2 as number | null, model: 'p/exec#high' as string | null,
    total: { input: 84_400, output: 380, reasoning: 0, cacheRead: 86_700, cacheWrite: 0, costUsd: '0.22' as string | null }, prices: prices as typeof prices | null, pricesFrom: 'opencode' as 'opencode' | 'artificial-analysis' | null,
  };
  assert.equal(recentLine({ ...chat, reply: took }), 'Chat: Execute, p/exec#high, 98% sure, 150 ms. Reply from p/exec#high: 14 requests, 84,400 tokens in, 380 out, 86,700 read from cache, 0 written to cache, $0.22. Prices for a million tokens: $3 in, $15 out, $0.3 cache read, $3.75 cache write. First request: 84,000 tokens read new, 1,200 from cache, $0.21, first word after 9.2 s.');
  const unlisted = { inputPerMillion: null, outputPerMillion: null, cacheReadPerMillion: null, cacheWritePerMillion: null };
  assert.equal(recentLine({ ...chat, note: 'not sure, so Plan', reply: { ...took, requests: 1, costUsd: null, seconds: null, model: null, total: { ...took.total, reasoning: 120, costUsd: '0' }, prices: unlisted } }),
    'Chat: Execute, p/exec#high, 98% sure, 150 ms (not sure, so Plan). Reply: 1 request, 84,400 tokens in, 380 out, 120 reasoning, 86,700 read from cache, 0 written to cache. Price: $0 or not listed. First request: 84,000 tokens read new, 1,200 from cache.', 'a cost of 0 can mean not listed, so it is not shown');
  assert.equal(recentLine({ ...chat, reply: { ...took, prices: { ...prices, inputPerMillion: '0', outputPerMillion: '0' } } }), recentLine({ ...chat, reply: { ...took, prices: unlisted } }), 'a price of $0 can mean not listed');
  assert.match(recentLine({ ...chat, reply: { ...took, prices: { ...prices, cacheWritePerMillion: null } } }), / \$0\.3 cache read\. First request/, 'a price that is not listed is left out');
  assert.equal(recentLine({ ...chat, reply: { ...took, model: null, total: null, prices: null } }), 'Chat: Execute, p/exec#high, 98% sure, 150 ms. Requests in the reply: 14. First request: 84,000 tokens read new, 1,200 from cache, $0.21, first word after 9.2 s.', 'a reply kept before 19 Nov 2026');
  assert.equal(recentLine({ ...chat, reply: null }), recentLine(chat));
});

test('cheapest first sorts by the input price, then the output price, compared exactly, with prices not listed last', () => {
  const model = (name: string, input: string | null, output: string | null) => ({ name, cost: { inputPerMillion: input, outputPerMillion: output, tiered: false } });
  const list = [model('none', null, null), model('b', '0.3', '1.2'), model('zero', '0', '0'), model('a', '0.3', '0.6'), model('tiny', '0.000001', '0'), model('big', '10', '30'), model('half', null, '1'), model('a2', '0.3', '0.6')];
  assert.deepEqual([...list].sort(cheapestFirst).map(item => item.name), ['zero', 'tiny', 'a', 'a2', 'b', 'big', 'half', 'none']);
  // Prices are compared as exact decimals: the same price written two ways ties, and the name decides.
  assert.equal(cheapestFirst(model('x', '0.3', '0'), model('y', '0.30', '0')), 'x'.localeCompare('y'));
});

test("the model to put in Desktop's picker after Relay switched a chat, and none after anything else", () => {
  // Desktop sends its picker's model with every message, so a picker left behind would undo Relay's switch on the next one (17 Nov).
  assert.deepEqual(pickerModel({ ...chat, model: 'claude-agent/sonnet' }), { providerID: 'claude-agent', modelID: 'sonnet' });
  assert.deepEqual(pickerModel(chat), { providerID: 'p', modelID: 'exec', variant: 'high' });
  assert.deepEqual(pickerModel({ ...chat, model: 'openrouter/anthropic/claude-x' }), { providerID: 'openrouter', modelID: 'anthropic/claude-x' }, 'only the first slash ends the provider');
  assert.equal(pickerModel({ ...chat, kind: 'helper' }), null, "a helper's model is not the chat's");
  assert.equal(pickerModel({ ...chat, model: null }), null, 'nothing was switched');
  for (const odd of ['noslash', '/m', 'p/', 'p/#high', 'p/m#']) assert.equal(pickerModel({ ...chat, model: odd }), null, odd);
});

test('a context window reads the way people say it, and one that is not listed is a dash, like a missing index', () => {
  assert.deepEqual([0, -1, Number.NaN, 512, 8192, 32768, 131072, 200000, 999_499, 999_500, 1_000_000, 1_048_576, 1_500_000, 2_000_000].map(contextLabel),
    ['—', '—', '—', '512', '8K', '33K', '131K', '200K', '999K', '1M', '1M', '1M', '1.5M', '2M']);
});

test('a price in the model table is short, and still never called free', () => {
  assert.equal(priceCell({ inputPerMillion: '3', outputPerMillion: '15', tiered: false }), '$3 / $15');
  assert.equal(priceCell({ inputPerMillion: '0', outputPerMillion: '0', tiered: false }), '$0 or not listed');
  assert.equal(priceCell({ inputPerMillion: null, outputPerMillion: null, tiered: false }), 'not listed');
  assert.equal(priceCell({ inputPerMillion: '1', outputPerMillion: null, tiered: true }), '$1 / not listed (base tier)');
});

test('the model table keeps the models that have every word typed in their name, id or provider, of one provider if chosen, in the order chosen', () => {
  const model = (providerID: string, id: string, name: string, input: string | null, context: number) => ({ providerID, id, name, cost: { inputPerMillion: input, outputPerMillion: input, cacheReadPerMillion: null, tiered: false }, limit: { context, output: 0 } });
  const models = [model('zeta', 'glm-5.3', 'GLM-5.3', '1.4', 200000), model('acme', 'acme-large', 'Acme Large', '3', 200000), model('acme', 'acme-mini', 'Acme Mini', '0.25', 128000), model('local', 'llama', 'Llama Local', null, 0), model('acme', 'acme-huge', 'Acme Huge', '15', 1000000)];
  const names = (query: string, provider: string, order: 'provider' | 'price' | 'context') => modelRows(models, { query, provider, order }).map(row => row.name);
  assert.deepEqual(names('', '', 'provider'), ['Acme Huge', 'Acme Large', 'Acme Mini', 'Llama Local', 'GLM-5.3'], 'by provider, then by name');
  assert.deepEqual(names('  ACME   l ', '', 'provider'), ['Acme Large'], 'every word, in any case, with extra spaces ignored');
  assert.deepEqual(names('5.3', '', 'provider'), ['GLM-5.3']);
  assert.deepEqual(names('zeta', '', 'provider'), ['GLM-5.3'], 'the provider counts as a word of the model');
  assert.deepEqual(modelRows([model('p', 'm1', 'Mega Model', '1', 1000)], { query: 'mega', provider: '', order: 'provider' }).map(row => row.name), ['Mega Model'], 'a word found only in the name, in another case');
  assert.deepEqual(names('', 'acme', 'price'), ['Acme Mini', 'Acme Large', 'Acme Huge']);
  assert.deepEqual(names('', '', 'price'), ['Acme Mini', 'GLM-5.3', 'Acme Large', 'Acme Huge', 'Llama Local'], 'cheapest first, a price not listed last');
  assert.deepEqual(names('', '', 'context'), ['Acme Huge', 'Acme Large', 'GLM-5.3', 'Acme Mini', 'Llama Local'], 'largest context first, a context not listed last');
  assert.deepEqual(names('nothing like it', '', 'provider'), []);
  assert.equal(models[0]!.name, 'GLM-5.3', 'the list it was given is left as it was');
});

test('Add puts in the default effort first, then each effort not in the list yet, and nothing once every effort is in', () => {
  const model = { providerID: 'acme', id: 'acme-large', variants: ['low', 'high'] };
  const pick = (variant: string | null) => ({ providerID: 'acme', id: 'acme-large', variant });
  assert.equal(nextEffort([], model), null);
  assert.equal(nextEffort([pick(null)], model), 'low');
  assert.equal(nextEffort([pick(null), pick('low')], model), 'high');
  assert.equal(nextEffort([pick('low')], model), null);
  assert.equal(nextEffort([pick(null), pick('low'), pick('high')], model), undefined);
  assert.equal(nextEffort([{ providerID: 'other', id: 'acme-large', variant: null }], model), null, 'the same id from another provider is another model');
  assert.equal(nextEffort([pick(null)], { ...model, variants: [] }), undefined);
});

test('the table can be ordered by the intelligence index, highest first, with models that have none last', () => {
  const model = (name: string, index: number | null) => ({ providerID: 'p', id: name.toLowerCase(), name, cost: { inputPerMillion: null, outputPerMillion: null, cacheReadPerMillion: null, tiered: false }, limit: { context: 0, output: 0 }, index });
  const rows = modelRows([model('Low', 20.5), model('None', null), model('High', 61), model('Also', 20.5)], { query: '', provider: '', order: 'index' });
  assert.deepEqual(rows.map(row => row.name), ['High', 'Also', 'Low', 'None']);
  assert.deepEqual([indexLabel(54.5), indexLabel(61), indexLabel(33.44), indexLabel(null), indexLabel(undefined)], ['54.5', '61', '33.4', '—', '—']);
});

// ---- Usage by model: the panel's cells and the text /relay-stats shows ----
const usageRow = (model: string, extra: Partial<UsageRow> = {}): UsageRow => ({
  model, messages: 1, requests: 1, input: 100, output: 10, reasoning: 0, cacheRead: 0, cacheWrite: 0, openCodeUsd: '0',
  byPrice: { input: null, output: null, cacheRead: null, cacheWrite: null }, prices: null, pricesFrom: null, ...extra,
});
const claude = usageRow('claude-agent/sonnet#low', {
  requests: 3, input: 12_300, output: 8450, reasoning: 120, cacheRead: 1_204_000, cacheWrite: 31_000,
  byPrice: { input: '0.0246', output: '0.0857', cacheRead: '0.1204', cacheWrite: '0.0775' },
  prices: { inputPerMillion: '2', outputPerMillion: '10', cacheReadPerMillion: '0.1', cacheWritePerMillion: '2.5' }, pricesFrom: 'artificial-analysis',
});
const glm = usageRow('opencode-go/glm-5.3', {
  messages: 2, requests: 6, input: 11_524, output: 30, cacheRead: 57_144, cacheWrite: 600,
  byPrice: { input: '0.034572', output: '0.00045', cacheRead: '0.0171432', cacheWrite: '0.00225' },
  prices: { inputPerMillion: '3', outputPerMillion: '15', cacheReadPerMillion: '0.3', cacheWritePerMillion: '3.75' }, pricesFrom: 'opencode',
});

test('usage by model: each row as the panel shows it', () => {
  assert.deepEqual(usageCells(claude), {
    model: 'claude-agent/sonnet', effort: 'low', requests: '3', input: '12,300', output: '8,450', cacheRead: '1,204,000', cacheWrite: '31,000', cost: '$0.3082*',
    byPrice: ['in 12,300 x $2 a million = $0.0246', 'out 8,450 + 120 reasoning x $10 a million = $0.0857', 'cache read 1,204,000 x $0.1 a million = $0.1204', 'cache write 31,000 x $2.5 a million = $0.0775'],
  });
  assert.deepEqual([usageCells(usageRow('local/llama')).effort, usageCells(usageRow('local/llama')).cost, usageCells(usageRow('local/llama')).byPrice], ['-', 'not listed', []]);
  const partly = usageCells({ ...glm, byPrice: { ...glm.byPrice, cacheWrite: null }, prices: { ...glm.prices!, cacheWritePerMillion: null }, openCodeUsd: '0.06' });
  assert.deepEqual([partly.cost, partly.byPrice.slice(3)], ['$0.0521652', ['cache write 600: no price listed', "OpenCode's own cost: $0.06"]]);
});

test('usage by model: the text /relay-stats shows, with the credit Artificial Analysis asks for', () => {
  const text = usageText({ since: '2026-11-19T09:00:00.000Z', rows: [claude, usageRow('local/llama'), glm], credit: 'Prices and index: Artificial Analysis (artificialanalysis.ai)' });
  assert.equal(text, [
    'Relay: usage by model, since 2026-11-19 09:00 UTC',
    '',
    `model${' '.repeat(16)}effort  requests${' '.repeat(6)}in${' '.repeat(4)}out  cache read  cache write${' '.repeat(8)}cost`,
    `claude-agent/sonnet  low${' '.repeat(12)}3  12,300  8,450${' '.repeat(3)}1,204,000${' '.repeat(7)}31,000${' '.repeat(4)}$0.3082*`,
    `local/llama${' '.repeat(10)}-${' '.repeat(14)}1${' '.repeat(5)}100${' '.repeat(5)}10${' '.repeat(11)}0${' '.repeat(12)}0  not listed`,
    `opencode-go/glm-5.3  -${' '.repeat(14)}6  11,524${' '.repeat(5)}30${' '.repeat(6)}57,144${' '.repeat(10)}600  $0.0544152`,
    '',
    'claude-agent/sonnet#low, cost by price:',
    '  in 12,300 x $2 a million = $0.0246',
    '  out 8,450 + 120 reasoning x $10 a million = $0.0857',
    '  cache read 1,204,000 x $0.1 a million = $0.1204',
    '  cache write 31,000 x $2.5 a million = $0.0775',
    'opencode-go/glm-5.3, cost by price:',
    '  in 11,524 x $3 a million = $0.034572',
    '  out 30 x $15 a million = $0.00045',
    '  cache read 57,144 x $0.3 a million = $0.0171432',
    '  cache write 600 x $3.75 a million = $0.00225',
    '',
    '* at Artificial Analysis prices, all or in part',
    'Prices and index: Artificial Analysis (artificialanalysis.ai)',
  ].join('\n'));
  assert.equal(usageText({ since: null, rows: [], credit: null }), 'No reply counted yet. Relay counts every message it places: /relay, or any message in a chat with Relay on.');
});

test('a cost line says tokens x price only when that is exactly the cost', () => {
  // Three replies of 1,000,000 tokens in: one before any price, one at $3 and one at $6 a million.
  const mixed = usageCells(usageRow('claude-agent/sonnet', { input: 3_000_000, byPrice: { input: '9', output: null, cacheRead: null, cacheWrite: null }, prices: { inputPerMillion: '6', outputPerMillion: null, cacheReadPerMillion: null, cacheWritePerMillion: null }, pricesFrom: 'artificial-analysis' }));
  assert.deepEqual(mixed.byPrice[0], "in 3,000,000: $9 by each reply's own price (the last was $6 a million)");
  assert.equal(usageCells(glm).byPrice[0], 'in 11,524 x $3 a million = $0.034572', 'exact, so said as a product');
});

test('ownChoicePart names the part of each model, and ownChoiceNote says why a list is not ranked', () => {
  const part = { kind: 'ranked', strongest: 'p/kimi#high', cheapest: 'p/flash' } as const;
  assert.equal(ownChoicePart(part, { providerID: 'p', id: 'kimi', variant: 'high' }), 'Relay: big work (highest index)');
  assert.equal(ownChoicePart(part, { providerID: 'p', id: 'flash', variant: null }), 'Relay: small work (cheapest)');
  assert.equal(ownChoicePart(part, { providerID: 'p', id: 'other', variant: null }), null);
  assert.equal(ownChoicePart({ kind: 'ranked', strongest: 'p/deep', cheapest: 'p/deep' }, { providerID: 'p', id: 'deep', variant: null }), 'Relay: all work (highest index and cheapest)');
  assert.equal(ownChoicePart(null, { providerID: 'p', id: 'deep', variant: null }), null);
  assert.equal(ownChoicePart({ kind: 'unranked', reason: 'no index for deep' }, { providerID: 'p', id: 'deep', variant: null }), null);
  assert.equal(ownChoiceNote({ kind: 'unranked', reason: 'no index for deep' }), "Relay can't rank this list: no index for deep. The first model is used.");
  assert.equal(ownChoiceNote(part), null);
  assert.equal(ownChoiceNote(null), null);
});

// 26 Nov: the owner's Claude login models read "price not listed" though Artificial Analysis's list, with their key, had their prices.
const api = { inputPerMillion: '2', outputPerMillion: '10', cacheReadPerMillion: '0.2', cacheWritePerMillion: '2.5' };
test("a model OpenCode lists no price for shows Artificial Analysis's API price, marked; OpenCode's own price always wins", () => {
  const none = { inputPerMillion: null, outputPerMillion: null, tiered: false }, own = { inputPerMillion: '3', outputPerMillion: '15', tiered: false };
  assert.equal(priceCell(none, api), '$2 / $10*');
  assert.equal(priceCell(own, api), '$3 / $15');
  assert.equal(priceCell(none, null), 'not listed');
  assert.equal(priceLabel(none, api), '$2 in / $10 out per 1M tokens on the API (Artificial Analysis)');
  assert.equal(priceLabel({ inputPerMillion: '0', outputPerMillion: '0', tiered: false }, api), '$0 or not listed', 'a $0 listing is OpenCode’s own answer');
});

test('under a chosen model: its price, its index and its context in one line', () => {
  const model = { cost: { inputPerMillion: null, outputPerMillion: null, tiered: false }, limit: { context: 1_000_000 }, variants: ['low', 'high'] };
  assert.equal(modelFacts(model, { index: 54.7, prices: api }), '$2 in / $10 out per 1M tokens on the API (Artificial Analysis) · index 54.7 at its highest effort · 1M context');
  assert.equal(modelFacts({ ...model, cost: { inputPerMillion: '0.15', outputPerMillion: '0.5', tiered: false }, variants: [] }, { index: null, prices: null }), '$0.15 in / $0.5 out per 1M tokens · no index found · 1M context');
  assert.equal(modelFacts({ ...model, limit: { context: 0 } }, undefined), 'price not listed · no index found · context not listed');
});

test("Cheapest first places a model by the price it shows, Artificial Analysis's too", () => {
  const row = (id: string, input: string | null, borrowed: typeof api | null = null) => ({ providerID: 'p', id, name: id, cost: { inputPerMillion: input, outputPerMillion: input }, limit: { context: 0 }, borrowed });
  const rows = [row('dear', '3'), row('sonnet', null, api), row('cheap', '1'), row('unknown', null)];
  assert.deepEqual(modelRows(rows, { query: '', provider: '', order: 'price' }).map(model => model.id), ['cheap', 'sonnet', 'dear', 'unknown']);
});

test("the index cell's tip names where the index came from", () => {
  assert.equal(indexTip({ matched: 'claude-sonnet-5-5', from: 'artificial-analysis', variants: ['low'] }), 'Artificial Analysis, for claude-sonnet-5-5, at its highest effort');
  assert.equal(indexTip({ matched: 'moonshotai/kimi-k3', from: 'openrouter', variants: [] }), "Artificial Analysis, from OpenRouter's copy, for moonshotai/kimi-k3");
  assert.equal(indexTip({ matched: null, from: null, variants: [] }), 'No index found for this model');
});

// 26 Nov (owner: "make sure prices, context, intelligence index shows for all models and providers ... add relay version in the side panel beside refresh button").
test('a borrowed price names its source; a free model reads $0 by its name, and a $0 listing alone is still never called free', () => {
  const none = { inputPerMillion: null, outputPerMillion: null, tiered: false }, zero = { inputPerMillion: '0', outputPerMillion: '0', tiered: false };
  assert.equal(priceCell(none, { ...api, from: 'openrouter' }), '$2 / $10*');
  assert.equal(priceLabel(none, { ...api, from: 'openrouter' }), '$2 in / $10 out per 1M tokens on the API (OpenRouter)');
  assert.equal(priceLabel(none, { ...api, from: 'artificial-analysis' }), '$2 in / $10 out per 1M tokens on the API (Artificial Analysis)');
  const free = { inputPerMillion: '0', outputPerMillion: '0', from: 'free' as const };
  assert.deepEqual([priceCell(zero, free), priceCell(none, free), priceLabel(zero, free)], ['$0 (free)', '$0 (free)', '$0 (free by its name)']);
  assert.deepEqual([priceCell(zero), priceLabel(zero)], ['$0 or not listed', '$0 or not listed']);
  assert.match(borrowedNote, /Artificial Analysis or OpenRouter/);
  assert.deepEqual([priceTip({ ...api, from: 'openrouter' }), priceTip(free), priceTip(null)], ["OpenRouter's price for this model on its maker's API", 'OpenCode offers this model free (by its name)', undefined]);
});

test('under a chosen model: the index of its own effort when there is one, and a context from OpenRouter says so', () => {
  const model = { cost: { inputPerMillion: null, outputPerMillion: null, tiered: false }, limit: { context: 1_000_000 }, variants: ['low', 'high'] };
  const score = { index: 54.7, prices: api, pricesFrom: 'artificial-analysis' as const, context: null, efforts: [{ variant: 'high', index: 41.5 }] };
  assert.equal(modelFacts(model, score, 'high'), '$2 in / $10 out per 1M tokens on the API (Artificial Analysis) · index 41.5 at high effort · 1M context');
  assert.equal(modelFacts(model, score, 'low'), '$2 in / $10 out per 1M tokens on the API (Artificial Analysis) · index 54.7 at its highest effort · 1M context');
  assert.equal(modelFacts({ ...model, limit: { context: 0 } }, { ...score, context: 500_000 }, null), '$2 in / $10 out per 1M tokens on the API (Artificial Analysis) · index 54.7 at its highest effort · 500K context (OpenRouter)');
});

test('the panel shows which Relay it is, as one short label', () => {
  assert.match(RELAY_VERSION, /^\d+\.\d+\.\d+$/);
  assert.equal(versionLabel, `Relay v${RELAY_VERSION}`);
});

// The hint for a model with no index (owner, 26 Nov): short in the table, a sentence under a chosen model; always marked as not a score.
const hint = (part: Partial<Parameters<typeof hintCell>[0] & object>) => ({ kind: 'none' as const, low: null, high: null, older: null, newer: null, count: 0, reason: null, ...part });
test('a hint reads as a bound or a range in the table, and never as a score', () => {
  assert.deepEqual([
    hintCell(hint({ kind: 'family', high: 54.7, newer: 'claude-sonnet-5-5' })), hintCell(hint({ kind: 'family', low: 44.2, older: 'claude-opus-5' })),
    hintCell(hint({ kind: 'family', low: 44.1, high: 57.3 })), hintCell(hint({ kind: 'price', low: 22.4, high: 35.1, count: 14 })), hintCell(hint({ reason: 'free' })), hintCell(null),
  ], ['<54.7', '>44.2', '44.1–57.3', '≈22.4–35.1', '—', '—']);
});

test('a hint says where it comes from, or why there is none', () => {
  assert.equal(hintText(hint({ kind: 'family', high: 54.7, newer: 'claude-sonnet-5-5' })), 'no index; likely below 54.7, the score of the newer claude-sonnet-5-5');
  assert.equal(hintText(hint({ kind: 'family', low: 44.2, older: 'claude-opus-5' })), 'no index; likely above 44.2, the score of the older claude-opus-5');
  assert.equal(hintText(hint({ kind: 'family', low: 44.1, high: 57.3, older: 'gpt-6-sol', newer: 'gpt-6-2-sol' })), 'no index; likely between 44.1 and 57.3, the scores of the older gpt-6-sol and the newer gpt-6-2-sol');
  assert.equal(hintText(hint({ kind: 'price', low: 22.4, high: 35.1, count: 14 })), 'no index; half of the 14 scored models at about its price score 22.4 to 35.1');
  assert.deepEqual(['free', 'decision', 'no-price', 'few-peers'].map(reason => hintText(hint({ reason: reason as 'free' }))), [
    'no index: no list scores this free model, and $0 says nothing of its strength', 'no index: the index does not score decision models',
    'no index: no price and no scored version to compare it with', 'no index: too few scored models at about its price to compare it with',
  ]);
  assert.equal(hintText(null), 'no index found');
});

test('under a chosen model with no index, the line gives the hint', () => {
  const model = { cost: { inputPerMillion: '3', outputPerMillion: '15', tiered: false }, limit: { context: 200_000 }, variants: [] };
  assert.equal(modelFacts(model, { index: null, prices: null, hint: hint({ kind: 'family', high: 54.7, newer: 'claude-sonnet-5-5' }) }), '$3 in / $15 out per 1M tokens · no index; likely below 54.7, the score of the newer claude-sonnet-5-5 · 200K context');
});

test('the cheapest decider is the lowest input price, then output; $0 counts only for a model free by its name', () => {
  type Lent = { inputPerMillion: string | null; outputPerMillion: string | null; from?: 'free' | 'openrouter' | 'artificial-analysis' };
  const d = (id: string, input: string | null, output: string | null, borrowed?: Lent) => ({ providerID: 'p', id, cost: { inputPerMillion: input, outputPerMillion: output }, ...(borrowed ? { borrowed } : {}) });
  const paid = [d('dear', '0.5', '2'), d('cheap', '0.1', '0'), d('zero', '0', '0'), d('tie', '0.1', '0.4')];
  assert.equal(cheapestDecider(paid), 'p/cheap', '$0 listed is "not listed", and output breaks the tie');
  assert.equal(cheapestDecider([...paid, d('gift-free', '0', '0', { inputPerMillion: '0', outputPerMillion: '0', from: 'free' })]), 'p/gift-free');
  assert.equal(cheapestDecider([d('dear', '0.5', '2'), d('lent', null, null, { inputPerMillion: '0.05', outputPerMillion: '0.2', from: 'openrouter' })]), 'p/lent', 'a borrowed price where OpenCode lists none');
  assert.equal(cheapestDecider([d('zero', '0', '0'), d('none', null, null)]), null);
});
