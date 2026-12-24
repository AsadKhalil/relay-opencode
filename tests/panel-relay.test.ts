import { test } from 'node:test';
import assert from 'node:assert/strict';
import { all, decision, listed, nameOf, openApp, record, texts, type Options } from './panel-host.js';

// Relay's side panel, driven the way a person drives it (tests/panel-host.ts): the panel file that ships, and Relay's real server part.
const choice = (id: string, variant: string | null = null, useFor = '') => ({ providerID: 'p', id, variant, useFor });
const JUDGE = { providerID: 'd', id: 'judge', variant: null }, SPARE = { providerID: 'd', id: 'spare', variant: null };
const NONE = { plan: [], execute: [], review: [] };
const NOW = '2026-11-24T20:30:00Z';
const settings = (more: object = {}) => ({ 'relay/settings': { revision: 3, modes: { ...NONE, plan: [choice('big', 'high', 'hard design')], execute: [choice('small')] }, decider: JUDGE, ...more } });
const scores = (...rows: [id: string, index: number][]) => ({ 'relay/intelligence': { fetchedAt: NOW, rows: rows.map(([id, index]) => [id, `x/${id}`, index]) } });
const relay = async (options: Options = {}) => { const app = await openApp(options); await app.open('models'); return app; };
const saved = (app: Awaited<ReturnType<typeof relay>>) => app.data.get('relay/settings') as { revision: number; modes: Record<string, unknown[]>; decider: unknown; backup?: unknown };

test('a first run says that Relay switches nothing yet, and what to do first', async () => {
  const app = await relay();
  assert.ok(app.sees(/^No decider chosen\. Until you choose one below, \/relay and Relay on send every message/));
  assert.deepEqual(app.names('button').filter(name => /Choose|Add a model/.test(name)), ['Choose a decider', 'Add a model to Plan', 'Add a model to Execute', 'Add a model to Review'], 'no backup before a decider');
  for (const mode of ['Plan', 'Execute', 'Review']) assert.ok(app.sees(`None yet: /relay leaves the chat as it is for ${mode}.`));
  assert.ok(app.sees('No /relay message yet.'));
  assert.ok(app.sees('3 models available'));
  assert.ok(app.sees(/^Relay v0\.3\.0$/));
});

test('choosing a decider: the list has decision models only, marks the cheapest, and one press saves it and closes the list', async () => {
  const app = await relay();
  await app.press('Choose a decider');
  assert.ok(app.sees('A cheap, fast decision model is enough to pick the mode.'));
  assert.deepEqual(app.names('button').filter(name => name.startsWith('Use ')), ['Use Judge from d as the decider', 'Use Spare from d as the decider']);
  assert.ok(app.sees('d · cheapest'));
  await app.press('Use Judge from d as the decider');
  assert.deepEqual([saved(app).decider, saved(app).revision], [JUDGE, 1]);
  assert.deepEqual(app.names('field').includes('Search models'), false, 'the list is closed');
  assert.ok(app.sees('judge'));
  assert.equal(app.sees(/No decider chosen/), false);
  await app.press('Remove the decider d / judge');
  assert.equal(saved(app).decider, null);
});

test('a backup decider is offered once there is a decider, can not be the same model, and can be taken away', async () => {
  const app = await relay({ stored: settings() });
  await app.press('Choose a backup decider');
  assert.equal(app.can('Use Judge from d as the backup decider'), false, 'the decider is no backup for itself');
  assert.ok(app.sees('d · the decider'));
  await app.press('Use Spare from d as the backup decider');
  assert.deepEqual(saved(app).backup, SPARE);
  await app.press('Change the backup');
  assert.equal(app.can('Use Spare from d as the backup decider'), false);
  assert.ok(app.sees('d · in use · cheapest'));
  await app.press('Keep this backup');
  await app.press('Remove the backup decider d / spare');
  assert.deepEqual(['backup' in saved(app), saved(app).decider], [false, JUDGE]);
});

test('a save that does not name the backup leaves it as it is', async () => {
  const app = await relay({ stored: settings({ backup: SPARE }) });
  await app.press('Remove p / small from Execute');
  assert.deepEqual([saved(app).backup, saved(app).modes.execute], [SPARE, []]);
  assert.equal('backup' in app.asked('saveRelay')[0]!.input, false);
});

test('the list of models can be searched, filtered and ordered, and says how many it shows', async () => {
  const app = await relay({ stored: scores(['big', 50], ['small', 20]) }), adds = () => app.names('button').filter(name => name.startsWith('Add ') && name.includes(' from ')).map(name => name.split(' ')[1]);
  const columns = () => app.texts().filter(text => ['$/M IN·OUT', 'INDEX', 'CTX'].includes(text)).length;
  assert.equal(columns(), 3);
  await app.press('Add a model to Plan');
  assert.equal(columns(), 6, 'the list names its columns too');
  assert.deepEqual([adds(), app.sees('3 of 3 models')], [['Big', 'Small', 'Other'], true]);
  assert.deepEqual(app.options('Provider'), ['All providers (3)', 'p (2)', 'q (1)']);
  await app.pick('Order', 'Cheapest first'); assert.deepEqual(adds(), ['Small', 'Big', 'Other'], 'a price not listed comes last');
  await app.pick('Order', 'Highest index'); assert.deepEqual(adds(), ['Big', 'Small', 'Other']);
  await app.pick('Order', 'Largest context'); assert.deepEqual(adds()[0], 'Big');
  await app.pick('Provider', 'q (1)'); assert.deepEqual([adds(), app.sees('1 of 3 models'), app.sees('q · no tools')], [['Other'], true, true]);
  await app.pick('Provider', 'All providers (3)');
  await app.type('Search models', 'p sma'); assert.deepEqual(adds(), ['Small'], 'every word counts');
  await app.type('Search models', 'nothing like it'); assert.ok(app.sees('No model matches. Try fewer words, or All providers.'));
  await app.key('Search models', 'Escape');
  assert.equal(app.names('field').includes('Search models'), false, 'Escape closes the list');
  assert.equal(app.focused(), 'Add a model to Plan', 'and the keyboard is back on what opened it');
  await app.press('Add a model to Plan');
  assert.deepEqual([app.value('Search models'), adds().length], ['', 3], 'it starts afresh');
});

test('adding a model takes the default effort first, then each effort that is not in the list yet', async () => {
  const app = await relay({ stored: settings({ modes: NONE }) });
  await app.press('Add a model to Plan');
  for (const variant of [null, 'low', 'high']) { await app.press('Add Big from p to Plan'); assert.deepEqual(saved(app).modes.plan!.at(-1), choice('big', variant)); }
  assert.equal(app.can('Add Big from p to Plan'), false, 'every effort is in');
  assert.ok(app.sees('p · in the list'));
  assert.equal(app.names('field').includes('Search models'), true, 'the list stays open for the next one');
  await app.press('Done');
  assert.equal(app.names('field').includes('Search models'), false);
});

test('an effort is changed on the strip, and one that is taken is not offered', async () => {
  const app = await relay({ stored: settings({ modes: { ...NONE, plan: [choice('big', 'high', 'hard design'), choice('big')] } }) });
  assert.deepEqual(app.options('Effort for big at high in Plan'), ['low', 'high'], 'the default is on the other strip');
  const strips = () => all(app.tree()).filter(node => node.props.role === 'listitem').map(node => node.props.key), before = strips();
  await app.pick('Effort for big at high in Plan', 'low');
  assert.deepEqual(strips(), before, 'the strip stays the same one for the app, so the keyboard stays on it');
  assert.deepEqual(saved(app).modes.plan, [choice('big', 'low', 'hard design'), choice('big')], 'the line goes along');
  assert.equal(app.value('What big at low is for in Plan'), 'hard design');
});

test('a change shows at once, so the next one is made on it and none is lost', async () => {
  const app = await relay({ stored: settings(), models: { '/one': [listed('p', 'big', { variants: ['low', 'medium', 'high'] }), listed('p', 'small')] } }), slow = app.hold('saveRelay');
  await app.pick('Effort for big at high in Plan', 'low');
  await app.pick('Effort for big at low in Plan', 'medium');
  assert.equal(app.value('What big at medium is for in Plan'), 'hard design');
  await app.type('What big at medium is for in Plan', 'architecture'); await app.leave('What big at medium is for in Plan');
  await app.press('Remove p / small from Execute');
  assert.deepEqual([app.asked('saveRelay').length, app.sees('None yet: /relay leaves the chat as it is for Execute.'), app.sees('2 models available · saving…')], [1, true, true], 'saved one after the other');
  await slow.end();
  assert.deepEqual([saved(app).modes, app.value('What big at medium is for in Plan'), app.sees(/saving…/)], [{ ...NONE, plan: [choice('big', 'medium', 'architecture')] }, 'architecture', false]);
  const again = app.hold('saveRelay');
  await app.pick('Effort for big at medium in Plan', 'high'); await app.press('Remove p / big / high from Plan');
  await again.end();
  assert.deepEqual(saved(app).modes, NONE);
});

test('the text cursor and a selection are drawn as they move', async () => {
  const app = await relay({ stored: settings() }), line = 'What big at high is for in Plan';
  await app.type(line, 'hard design'); await app.press('Add a model to Plan');
  for (const name of [line, 'Search models', 'A sample message to try the decider with']) { await app.type(name, 'some words'); app.tree(); await app.select(name, 4); app.tree(); await app.select(name, 0, 4); app.tree(); }
});

test('a "use it for" line is saved when the field is left or Enter is pressed, tidied, and only when it changed', async () => {
  const app = await relay({ stored: settings() }), line = 'What big at high is for in Plan';
  await app.type(line, '  hard   design, and  architecture ');
  assert.equal(app.asked('saveRelay').length, 0, 'nothing while it is typed');
  await app.leave(line);
  assert.deepEqual([saved(app).modes.plan, app.value(line)], [[choice('big', 'high', 'hard design, and architecture')], 'hard design, and architecture']);
  await app.type(line, 'hard design, and architecture'); await app.leave(line);
  assert.equal(app.asked('saveRelay').length, 1, 'no save for the same words');
  await app.type(line, 'plans'); await app.enter(line);
  assert.deepEqual(saved(app).modes.plan, [choice('big', 'high', 'plans')]);
  await app.leave(line);
  assert.equal(app.asked('saveRelay').length, 2);
});

test('a line that is too long says so, and what fits is saved', async () => {
  const app = await relay({ stored: settings() }), line = 'What big at high is for in Plan';
  await app.type(line, 'x'.repeat(200)); assert.equal(app.sees(/At most 200 characters/), false);
  await app.type(line, 'x'.repeat(205)); assert.ok(app.sees('At most 200 characters: the last 5 are left out.'));
  await app.leave(line);
  assert.deepEqual([saved(app).modes.plan, app.value(line).length], [[choice('big', 'high', 'x'.repeat(200))], 200]);
});

test('what is being typed is not replaced when the settings are loaded again', async () => {
  const app = await relay({ stored: settings() }), line = 'What big at high is for in Plan';
  await app.type(line, 'half a li');
  await app.press('Refresh');
  assert.equal(app.value(line), 'half a li');
  const elsewhere = saved(app); app.data.set('relay/settings', { ...elsewhere, revision: 4, modes: { ...elsewhere.modes, execute: [choice('small', null, 'from another window')] } });
  await app.press('Refresh');
  assert.deepEqual([app.value(line), app.value('What small is for in Execute')], ['half a li', 'from another window']);
});

test('a line left just before another press is kept: changes are saved one after the other', async () => {
  const app = await relay({ stored: settings() });
  const slow = app.hold('saveRelay');
  await app.type('What big at high is for in Plan', 'everyday plans');
  await app.leave('What big at high is for in Plan');
  await app.press('Remove p / small from Execute');
  assert.deepEqual([slow.waiting(), app.sees('3 models available · saving…')], [1, true]);
  await slow.release(); await slow.release(); await slow.end();
  assert.deepEqual([saved(app).modes.plan, saved(app).modes.execute, saved(app).revision], [[choice('big', 'high', 'everyday plans')], [], 5]);
  assert.equal(app.sees(/saving…/), false);
});

test('the changes that were made before a folder was loaded are kept', async () => {
  const app = await relay({ stored: settings() });
  app.unload('/one', 1000); await app.pick('Effort for big at high in Plan', 'low'); await app.pass(4000);
  assert.deepEqual([saved(app).modes.plan, app.sees(/unavailable/)], [[choice('big', 'low', 'hard design')], false]);
  app.unload('/two', 3000); await app.show('ses-2', 'models');
  assert.ok(app.sees('Loading…') && !app.sees(/unavailable/));
  await app.pass(8000);
  assert.ok(app.sees('big') && app.sees('3 models available') && !app.sees(/unavailable/));
});

test("a change of the decider is left out when another window has chosen another model since", async () => {
  const deciders = [listed('d', 'judge', { variants: ['low', 'high'] }), listed('d', 'spare'), listed('d', 'third')], THIRD = { providerID: 'd', id: 'third', variant: null };
  for (const change of [(app: Awaited<ReturnType<typeof relay>>) => app.pick('Effort for the decider', 'high'), (app: Awaited<ReturnType<typeof relay>>) => app.press('Remove the decider d / judge')]) {
    const app = await relay({ stored: settings(), deciders });
    app.data.set('relay/settings', { ...saved(app), revision: 4, decider: THIRD });
    await change(app);
    assert.deepEqual([saved(app).decider, app.sees('third'), app.sees(/stale/i)], [THIRD, true, false], 'and the panel shows that one');
  }
  const app = await relay({ stored: settings(), deciders });
  await app.pick('Effort for the decider', 'high');
  assert.deepEqual(saved(app).decider, { ...JUDGE, variant: 'high' });
});

test("a change that another window's save got ahead of is made again on what that window saved", async () => {
  const app = await relay({ stored: settings() });
  app.data.set('relay/settings', { ...saved(app), revision: 4, modes: { ...saved(app).modes, review: [choice('big')] } });
  await app.press('Remove p / small from Execute');
  assert.deepEqual([saved(app).modes.review, saved(app).modes.execute, saved(app).revision], [[choice('big')], [], 5]);
  assert.equal(app.sees(/stale/i), false);
});

test("a save that is refused shows the server's own words, and the next one clears them", async () => {
  const app = await relay({ stored: settings({ modes: NONE }) });
  await app.press('Add a model to Plan');
  app.break('saveRelay', 422, 'Selected model or variant is unavailable');
  await app.press('Add Small from p to Plan');
  assert.ok(app.texts().includes('Could not save: Selected model or variant is unavailable'));
  assert.equal(texts(all(app.tree()).find(node => node.props.key === 'body')!).some(text => text.includes('is unavailable')), false, 'it stands under the board, so it is on the screen wherever the board is scrolled to');
  assert.deepEqual([saved(app).modes.plan, app.sees('None yet: /relay leaves the chat as it is for Plan.')], [[], true], 'the model is off the board again');
  app.mend(); await app.press('Add Small from p to Plan');
  assert.deepEqual([app.sees('Selected model or variant is unavailable'), saved(app).modes.plan], [false, [choice('small')]]);
});

test('a line that can not be saved stays in its field, and Enter tries again', async () => {
  const app = await relay({ stored: settings() }), line = 'What big at high is for in Plan';
  app.break('saveRelay', 0, 'connection refused');
  await app.type(line, 'architecture'); await app.leave(line);
  assert.deepEqual([app.value(line), app.sees('connection refused'), saved(app).modes.plan], ['architecture', true, [choice('big', 'high', 'hard design')]]);
  app.mend(); await app.enter(line);
  assert.deepEqual([app.value(line), app.sees('connection refused'), saved(app).modes.plan], ['architecture', false, [choice('big', 'high', 'architecture')]]);
});

test('an older answer that comes late does not undo a save on the screen', async () => {
  const app = await relay({ stored: settings() });
  const slow = app.hold('getRelay');
  await app.press('Refresh');
  await app.press('Remove p / small from Execute');
  assert.ok(app.sees('None yet: /relay leaves the chat as it is for Execute.'));
  await slow.end();
  assert.ok(app.sees('None yet: /relay leaves the chat as it is for Execute.'));
});

test('a model that OpenCode no longer offers is stamped, and the bay says what to do', async () => {
  const app = await relay({ stored: settings({ modes: { ...NONE, plan: [choice('gone', 'high')] }, decider: { providerID: 'd', id: 'gone', variant: null } }) });
  assert.equal(app.texts().filter(text => text === 'UNAVAILABLE').length, 2, 'the decider and the plan model');
  assert.ok(app.sees('OpenCode no longer offers this model: remove it, or reconnect its provider.'));
  assert.ok(app.sees('high'), 'its effort is still shown');
  await app.press('Remove p / gone / high from Plan');
  assert.deepEqual(saved(app).modes.plan, []);
});

test("Relay's own choice is stamped on the strips, and a list it can not rank says why", async () => {
  const modes = { ...NONE, execute: [choice('big'), choice('small')], plan: [choice('big', null, 'design'), choice('small')] };
  const ranked = await relay({ stored: { ...settings({ modes }), ...scores(['big', 50], ['small', 20]) } });
  assert.deepEqual(ranked.texts().filter(text => / WORK$/.test(text)), ['BIG WORK', 'SMALL WORK'], 'Execute only: Plan has a line');
  assert.ok(ranked.tips().includes('Relay: small work (cheapest)'));
  assert.ok(ranked.sees('Your lines decide between these') && ranked.sees('No lines: Relay picks by the size of the work'));
  const unranked = await relay({ stored: { ...settings({ modes }), ...scores(['big', 50]) } });
  assert.ok(unranked.sees("Relay can't rank this list: no index for small. The first model is used."));
  // The very first time, the public list comes in while the panel opens: what it brings counts at once, not after a Refresh.
  const list = { data: [['big', 50], ['small', 20]].map(([id, index]) => ({ id: `x/${id}`, canonical_slug: `x/${id}`, name: id, benchmarks: { artificial_analysis: { intelligence_index: index } } })) };
  const first = await relay({ stored: settings({ modes }), fetcher: (async () => new Response(JSON.stringify(list))) as typeof fetch });
  assert.deepEqual([first.texts().filter(text => / WORK$/.test(text)), first.sees("Relay can't rank this list")], [['BIG WORK', 'SMALL WORK'], false]);
});

test('the figures of a strip: price, index at its own effort, context, and a sentence behind each', async () => {
  const app = await relay({ stored: { ...settings(), ...scores(['big', 50]) } });
  const seen = app.texts();
  for (const figure of ['$2', '$10', '50', '1M', '$0.15', '$0.5', '200K']) assert.ok(seen.includes(figure), figure);
  assert.ok(app.tips().some(tip => tip.includes('$2 in / $10 out per 1M tokens') && tip.includes('index 50')));
  assert.ok(app.sees('CTX'));
});

test('the test box: nothing to press without a message, and the answer or the refusal is shown', async () => {
  const app = await relay({ stored: settings(), decisions: () => ({ answers: [{ type: 'choice', name: 'mode', choice: 'execute', probabilities: [], confidence: 0.9 }], cost: 0.00004 }) });
  const box = 'A sample message to try the decider with';
  assert.equal(app.can('Try'), false);
  await app.type(box, 'fix the login test'); await app.press('Try');
  assert.ok(app.sees(/^Execute, p\/small, 90% sure, .*cost \$0\.00004/));
  app.break('testDecider', 0, 'connection refused'); await app.enter(box);
  assert.ok(app.sees('connection refused'));
  const none = await relay(); await none.type(box, 'fix it');
  assert.equal(none.can('Try'), false, 'no decider to ask');
});

test('what it sends, and to whom, is folded away until it is asked for', async () => {
  const app = await relay({ stored: settings({ backup: { providerID: 'q', id: 'spare', variant: null } }) });
  assert.equal(app.sees(/^To choose, Relay sends to/), false);
  await app.press('Show What it sends to d and q');
  assert.ok(app.sees(/^To choose, Relay sends to d: your message text \(at most 4,000 characters/));
  await app.press('Hide What it sends to d and q');
  assert.equal(app.sees(/^To choose, Relay sends to/), false);
});

test('the cost strip adds up seven days, marks borrowed prices, and opens the usage tab', async () => {
  const app = await relay({ stored: { ...settings(), ...record('2026-11-24T10:00:00.000Z'), ...record('2026-11-19T10:00:00.000Z', { pricesFrom: 'artificial-analysis' }), ...record('2026-11-10T10:00:00.000Z') } });
  assert.deepEqual(app.asked('getUsageLog')[0]!.input.from, '2026-11-18T05:00:00.000Z', 'from midnight in the app\'s own time zone');
  assert.ok(app.sees('$2.12*') && app.sees('2M'));
  await app.press('Open Relay usage');
  assert.equal(app.state('usage'), 'visible');
});

test('the cost strip counts a reply once its chat is done', async () => {
  const app = await relay({ stored: record('2026-11-24T10:00:00.000Z') });
  assert.ok(app.texts().includes('$1.06'));
  await app.work('ses-1', true);
  for (const [key, value] of Object.entries(record('2026-11-24T20:29:00.000Z'))) app.data.set(key, value);
  const asked = app.asked('getUsageLog').length;
  await app.work('ses-1', false); await app.pass(2500);
  assert.ok(app.texts().includes('$2.12'), app.texts().join(' | '));
  assert.equal(app.asked('getUsageLog').length, asked + 1, 'one call for a reply');
});

test('recent choices: a line each, newest first, with the whole sentence behind it', async () => {
  const helper = decision({ at: '2026-11-23T15:00:00.000Z', kind: 'helper', mode: null, confidence: null, model: null, note: null, costUsd: null });
  const app = await relay({ stored: { ...settings(), 'relay/decisions': [helper, decision()] } });
  assert.ok(app.sees('Last choice: Execute, p/small, 92% sure, 840 ms (small work, so the cheapest).'));
  assert.ok(app.sees('2 of the last 20'));
  await app.press('Show Recent choices');
  const seen = app.texts();
  for (const text of ['14:05', 'EXECUTE', 'small', '92%', '11-23', 'NONE', 'left as it was']) assert.ok(seen.includes(text), text);
  assert.ok(app.tips().some(tip => tip.startsWith('11-24 14:05 · Chat: Execute, p/small, 92% sure')));
});

test('recent choices follow the chat on the screen while the panel is open, without asking every few seconds', async () => {
  const app = await relay({ stored: settings() });
  await app.pass(60_000);
  assert.equal(app.asked('getRelayDecisions').length, 0);
  app.data.set('relay/decisions', [decision()]);
  await app.work('ses-1', true);
  assert.ok(app.sees(/^Last choice: Execute, p\/small/));
  await app.work('ses-1', false);
  const reply = { requests: 3, fresh: 100, cached: 50, costUsd: '0.0049', seconds: 1.4, model: 'p/small', total: { input: 100, output: 20, reasoning: 0, cacheRead: 50, cacheWrite: 0, costUsd: '0.0049' }, prices: null, pricesFrom: null };
  app.data.set('relay/decisions', [decision({ reply })]);
  await app.pass(2500);
  await app.press('Show Recent choices');
  assert.ok(app.sees('$0.0049'), 'what the reply took is noted a moment after the chat is done');
  const asked = app.asked('getRelayDecisions').length; await app.press('Hide Recent choices');
  await app.run('open'); await app.work('ses-1', true);
  assert.equal(app.asked('getRelayDecisions').length, asked, 'a closed panel asks nothing');
});

test("the Artificial Analysis key is typed into the app's own hidden box, sent once, and never on the panel", async () => {
  const app = await relay({ stored: settings(), fetcher: (async () => new Response('{}', { status: 401 })) as typeof fetch }), KEY = 'aa_1234567890abcdef';
  await app.press('Show Prices from Artificial Analysis');
  assert.deepEqual([app.sees('no key'), app.can('Remove the key')], [true, false]);
  await app.press('Save a key');
  assert.deepEqual([app.dialogs.length, app.dialogs[0]!.secret, app.asked('setPriceKey').length], [1, true, 0], 'closing the box saves nothing');
  app.answer(`  ${KEY} `); await app.press('Save a key');
  assert.deepEqual(app.asked('setPriceKey').map(call => call.input), [{ key: KEY }]);
  assert.ok(app.sees(/^Key saved, but /) && app.sees('key saved'));
  assert.equal(JSON.stringify([app.texts(), app.tips(), app.names('button'), app.toasts]).includes(KEY), false);
  await app.press('Remove the key');
  assert.deepEqual([app.asked('setPriceKey').at(-1)!.input, app.sees('Key removed.'), app.sees('no key')], [{ key: null }, true, true]);
  app.answer('has a space'); await app.press('Save a key');
  assert.ok(app.sees(/does not look like/));
});

test('the drawers explain how Relay works and what goes with every review', async () => {
  const app = await relay({ stored: settings() });
  await app.press('Show How Relay works');
  for (const text of [/^To send every message in one chat through Relay/, /^Several models: write a line for each/, /^Index: /, 'These settings are the same in every project.', /Settings/]) assert.ok(app.sees(text), String(text));
  await app.press('Show Review rules');
  assert.ok(app.sees('When you review work in this chat, follow these rules.'));
});

test('when the settings can not be loaded, the panel says why, and Refresh tries again', async () => {
  const app = await openApp({ stored: settings() });
  app.break('getRelay', 0, 'POST /api/rpc/relay-opencode/getRelay?location%5Bdirectory%5D=C%3A%5Cwork: connection failed: refused'); await app.open('models');
  assert.ok(app.texts().includes("Could not load Relay's settings: connection failed: refused"), 'without the address of the request, which the app puts in front');
  assert.equal(app.names('button').some(name => name.startsWith('Add a model')), false, 'nothing to change that could overwrite what is saved');
  app.mend(); await app.press('Refresh');
  assert.ok(app.sees('judge') && !app.sees(/connection failed/));
});

test('lists that are late or missing do not hold the rest up', async () => {
  const app = await openApp({ stored: settings() });
  for (const method of ['listIntelligence', 'getOwnChoice', 'getUsageLog']) app.break(method, 500, 'no');
  await app.open('models');
  assert.ok(app.sees('judge') && app.sees('big'));
  await app.press('Show How Relay works');
  assert.ok(app.sees('Index: not shown (no).'));
});

test('when only the list of models can not be loaded, that is what it says', async () => {
  const app = await openApp({ stored: settings() });
  app.break('listModels', 0, 'timed out'); await app.open('models');
  assert.ok(app.sees('judge') && app.sees('Could not load the models: timed out') && !app.sees(/Could not load Relay's settings/));
  app.mend(); await app.press('Refresh');
  assert.ok(app.sees('3 models available') && !app.sees(/timed out/));
});

test("another project's chat gets its own models, and never the first one's", async () => {
  const app = await relay({ stored: settings(), models: { '/two': [listed('p', 'big', { name: 'Big', variants: ['low', 'high'] })] } });
  const slow = app.hold('listModels');
  await app.show('ses-2', 'models');
  assert.deepEqual([app.sees('3 models available'), app.sees('$2'), app.sees('UNAVAILABLE')], [false, false, false], "none of the first project's models while the answer is on its way");
  await slow.end();
  assert.ok(app.sees('1 model available'));
  assert.equal(app.texts().filter(text => text === 'UNAVAILABLE').length, 1, 'small is not offered there');
  assert.deepEqual([...new Set(app.sent.filter(call => call.directory === '/two').map(call => call.server))], ['local']);
  await app.press('Add a model to Plan');
  assert.deepEqual(app.names('button').filter(name => /^Add .* from /.test(name)), ['Add Big from p to Plan']);
});

test('the board follows the light of the app', async () => {
  const app = await relay(), fill = () => all(app.tree()).find(node => node.props.fill)!.props.fill;
  assert.equal(fill(), '#e3e5e0');
  app.light(true);
  assert.equal(fill(), '#121315');
});

test('every control has a name of its own', async () => {
  const app = await relay({ stored: { ...settings({ modes: { ...NONE, plan: [choice('big', 'high'), choice('big'), choice('small')], execute: [choice('big')] }, backup: SPARE }), 'relay/decisions': [decision()] } });
  const controls = all(app.tree()).filter(node => node.props.onPress || ['select', 'field'].includes(node.type)), names = controls.map(nameOf);
  assert.deepEqual(names.filter((name, at) => !name || names.indexOf(name) !== at), []);
  assert.ok(controls.every(node => node.type !== 'row' && node.type !== 'box' || (node.props.role === 'button' && node.props.focusable)), 'what is pressed can be reached with the keyboard');
  assert.ok(texts(app.tree()).length > 40);
});
