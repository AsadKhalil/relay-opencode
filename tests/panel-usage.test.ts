import { test } from 'node:test';
import assert from 'node:assert/strict';
import { all, listed, nameOf, openApp, record, texts, type Options, type TestApp } from './panel-host.js';

// The Relay usage tab, driven the way a person drives it (tests/panel-host.ts), with Relay's real server part adding up the records.
const TODAY = '2026-11-24T10:00:00.000Z', OLDER = '2026-11-10T10:00:00.000Z', KEY = { 'relay/aa-key': 'aa_1234567890abcdef' };
const usage = async (options: Options = {}) => { const app = await openApp({ stored: { ...record(TODAY), ...record('2026-11-19T10:00:00.000Z', { model: 'q/other', costByPrice: null }), ...record(OLDER) }, ...options }); await app.open('usage'); return app; };
const last = (app: TestApp) => app.asked('getUsageLog').at(-1)!;
const PLAIN = { search: '', provider: null, effort: null, mode: null, relay: 'any', kind: 'any', project: null, chat: null };

test('it opens on the last seven days of every chat, by the clock of the app', async () => {
  const app = await usage();
  assert.deepEqual(app.asked('getUsageLog').map(call => call.input), [{ ...PLAIN, from: '2026-11-18T05:00:00.000Z', to: '2026-11-24T20:30:00.000Z', tzOffsetMinutes: -300 }]);
  const seen = app.texts();
  for (const text of ['$1.06', '1 reply with no price', '2M', '1.8M in · 200K out', '2', '2 requests', 'COST BY DAY']) assert.ok(seen.includes(text), text);
  await app.press('30 days');
  assert.equal(last(app).input.from, '2026-10-26T05:00:00.000Z');
  assert.ok(app.texts().includes('$2.12') && app.names('button').includes('30 days, chosen'));
});

test('opening the tab asks once, and so does Refresh', async () => {
  const app = await usage();
  await app.press('Refresh');
  assert.deepEqual(app.sent.map(call => call.method).filter(method => method !== 'getRelayChat'), ['getUsageLog', 'getUsageLog'], 'the pill has its own call');
});

test('This chat follows the chat on the screen, and All chats goes back', async () => {
  const app = await usage({ stored: { ...record(TODAY), ...record('2026-11-23T10:00:00.000Z', { sessionID: 'ses-2', project: '/two' }) } });
  assert.ok(app.texts().includes('$2.12'));
  await app.press('This chat');
  assert.deepEqual([last(app).input.chat, app.texts().includes('$1.06')], ['ses-1', true]);
  const slow = app.hold('getUsageLog');
  await app.show('ses-2', 'usage');
  assert.deepEqual([last(app).input.chat, last(app).directory, app.texts().includes('$1.06')], ['ses-2', '/two', false], "the first chat's figures are not shown as the second's");
  await slow.end();
  assert.ok(app.texts().includes('$1.06'));
  await app.press('All chats');
  assert.deepEqual([last(app).input.chat, app.texts().includes('$2.12')], [null, true]);
});

test('the chart: a column a day with its sentence, by cost, tokens or requests, and never fewer than seven columns', async () => {
  const app = await usage(), columns = () => all(app.tree()).find(node => node.props.label === 'Cost by day' || node.props.label === 'Tokens by day')!.children;
  assert.equal(columns().length, 7);
  assert.ok(app.tips().includes('2026-11-24: p/small $1.06'), app.tips().join(' | '));
  assert.ok(app.tips().includes('2026-11-22: no use'));
  assert.ok(app.sees('Tu 24') && app.sees('p/small') && app.sees('q/other'));
  await app.press('Tokens');
  assert.ok(app.texts().includes('TOKENS BY DAY') && app.tips().includes('2026-11-19: q/other 1M tokens'));
  await app.press('Today');
  assert.deepEqual([columns().length, columns().filter(column => column.children.length).length], [7, 1], 'one day stands among empty columns');
  assert.equal(app.asked('getUsageLog').length, 2, 'another measure needs no new answer');
});

test('a small part of a tall column can still be seen', async () => {
  const app = await usage({ stored: { ...record(TODAY), ...record('2026-11-24T11:00:00.000Z', { model: 'p/big', costByPrice: '0.0001', input: 40, output: 1 }) } });
  const column = all(app.tree()).find(node => node.props.label === 'Cost by day')!.children.at(-1)!;
  assert.equal(column.children.length, 2);
  assert.ok(column.children.every(part => part.props.h >= 1));
});

test('more than five models: the rest are one colour, named other', async () => {
  const app = await usage({ stored: Object.assign({}, ...Array.from({ length: 7 }, (_, at) => record(`2026-11-24T1${at}:00:00.000Z`, { model: `p/m${at}`, costByPrice: `0.${9 - at}` }))) });
  const legend = app.texts().slice(0, app.texts().indexOf('BY MODEL'));
  assert.ok(legend.includes('other') && legend.includes('p/m4') && !legend.includes('p/m5'));
});

test('a range with no price says where to look instead', async () => {
  const app = await usage({ stored: record(TODAY, { model: 'q/other', costByPrice: null }) });
  assert.ok(app.sees('No price in this range: see Tokens or Requests.') && app.texts().includes('no price'));
  await app.press('Tokens');
  assert.equal(app.sees('No price in this range: see Tokens or Requests.'), false);
});

test('a press on a model shows that model only, and Clear takes every filter away', async () => {
  const app = await usage();
  await app.press('Show only q/other');
  assert.deepEqual([last(app).input.search, app.value('Search models'), app.sees('Filtered: "q/other"')], ['q/other', 'q/other', true]);
  await app.press('Show Filters'); await app.pick('Kind', 'Chats');
  assert.ok(app.sees('Filtered: "q/other" and 1 filter') && app.sees('1 on'));
  await app.press('Clear');
  assert.deepEqual([last(app).input.search, last(app).input.kind, app.value('Search models'), app.sees(/^Filtered/)], ['', 'any', '', false]);
});

test('the search waits for a pause in typing', async () => {
  const app = await usage();
  for (const text of ['s', 'sm', ' small ']) { await app.type('Search models', text); await app.pass(100); }
  assert.equal(app.asked('getUsageLog').length, 1);
  await app.pass(300);
  assert.deepEqual([app.asked('getUsageLog').length, last(app).input.search], [2, 'small']);
  await app.pass(1000);
  assert.equal(app.asked('getUsageLog').length, 2);
});

test('the filters name what the range holds, and two folders with one name are told apart', async () => {
  const app = await usage({ stored: { ...record(TODAY, { project: 'C:\\work\\shop', agent: 'plan' }), ...record('2026-11-23T10:00:00.000Z', { project: '/srv/shop' }), ...record('2026-11-22T10:00:00.000Z', { project: '/srv/site', model: 'q/other#high' }) } });
  await app.press('Show Filters');
  assert.deepEqual([app.options('Provider'), app.options('Effort'), app.options('Mode or agent')], [['All providers', 'p', 'q'], ['All efforts', 'default', 'high'], ['All modes', 'build', 'plan']]);
  assert.deepEqual([...app.options('Project')].sort(), ['/srv/shop', 'All projects', 'C:\\work\\shop', 'site']);
  await app.pick('Project', 'site');
  assert.deepEqual([last(app).input.project, app.sees('Filtered: 1 filter')], ['/srv/site', true]);
  await app.pick('Project', 'All projects'); await app.pick('Provider', 'q'); await app.pick('Relay on or off', 'Relay off');
  assert.deepEqual([last(app).input.project, last(app).input.provider, last(app).input.relay, app.sees('Filtered: 2 filters')], [null, 'q', 'off', true]);
  await app.press('Today');
  assert.deepEqual(app.options('Provider'), ['All providers', 'p', 'q'], 'a filter that is on stays in its list, also when the range has nothing of it');
});

test('the text cursor in the search is drawn as it moves', async () => {
  const app = await usage(); await app.type('Search models', 'small');
  for (const [from, to] of [[2, 2], [0, 3]] as const) { app.tree(); await app.select('Search models', from, to); app.tree(); }
});

test('it asks again every 30 seconds, but only while the tab is on the screen and no answer is awaited', async () => {
  const app = await usage();
  await app.pass(61_000);
  assert.equal(app.asked('getUsageLog').length, 3);
  const slow = app.hold('getUsageLog');
  await app.pass(120_000);
  assert.equal(slow.waiting(), 1, 'slow answers do not pile up');
  await slow.end(); await app.run('usage');
  assert.equal(app.state('usage'), 'closed');
  const asked = app.asked('getUsageLog').length; await app.pass(120_000);
  assert.equal(app.asked('getUsageLog').length, asked);
});

test('a slower, older answer never replaces a newer one', async () => {
  const app = await openApp({ stored: { ...record(TODAY), ...record(OLDER) } }), slow = app.hold('getUsageLog');
  await app.open('usage'); await app.press('30 days');
  assert.equal(slow.waiting(), 2);
  await slow.release(1);
  assert.ok(app.texts().includes('$2.12'));
  await slow.release(0);
  assert.ok(app.texts().includes('$2.12'));
});

test('a failure is shown in its own words, and the figures stay', async () => {
  const app = await usage();
  app.break('getUsageLog', 0, 'connection refused'); await app.press('Refresh');
  assert.ok(app.sees('connection refused') && app.texts().includes('$1.06'));
  app.mend(); await app.press('Refresh');
  assert.equal(app.sees('connection refused'), false);
});

test('a range with no replies says so, with what narrows it', async () => {
  const app = await usage({ stored: {} });
  assert.ok(app.sees(/^No replies in this range\. Relay counts every chat/));
  await app.press('This chat');
  assert.ok(app.sees(/^No replies in this range in this chat\. /));
});

const moved = { ...record('2026-11-23T10:00:00.000Z', { model: 'p/big', costByPrice: '2.8', again: 0 }), ...record(TODAY, { again: 0, relay: { mode: 'execute', note: null, from: 'p/big', start: 'p/big', deciderUsd: '0.0001' } }) };
test('Relay switching: what it moved, what that cost, and what the same replies would have cost', async () => {
  const app = await usage({ stored: { ...moved, 'relay/settings': { revision: 1, modes: { plan: [{ providerID: 'p', id: 'big', variant: null, useFor: '' }], execute: [], review: [] }, decider: null } } });
  const plate = () => { const seen = app.texts(); return seen.slice(seen.indexOf('RELAY SWITCHING')); };
  for (const text of ['SWITCHES', '1', 'SPENT', '$3.86', 'WITHOUT SWITCHING', '$5.60', 'SAVED', '$1.74 · 31%', 'SWITCHES TO EACH MODEL', 'small']) assert.ok(plate().includes(text), `${text} in ${plate().join(' | ')}`);
  assert.ok(app.sees(/^An estimate: the same replies at the prices of each chat's model before Relay first moved it/));
  assert.ok(app.sees(/^1 chat compared · Relay's decisions \$0\.0001\. /));
  assert.ok(app.tips().includes('2026-11-24: spent $1.06, without switching $2.80, saved $1.74'), app.tips().join(' | '));
  await app.press('Plan model');
  assert.ok(app.sees(/^An estimate: the same replies at the prices of your Plan model, p\/big\./));
  assert.equal(app.asked('getUsageLog').length, 1);
});

test('switching that cost more says so, and does not call it saved', async () => {
  const app = await usage({ stored: record(TODAY, { model: 'p/big', costByPrice: '2.8', again: 0, relay: { mode: 'plan', note: null, from: 'p/small', start: 'p/small', deciderUsd: null } }) });
  const plate = app.texts().slice(app.texts().indexOf('RELAY SWITCHING'));
  assert.equal(plate[plate.indexOf('EXTRA COST') + 1], '$2.62', plate.join(' | ')); assert.equal(plate.includes('SAVED'), false);
});

test('90 days: a column is about three points wide, and both what was spent and the cost without switching still show in it', async () => {
  const columns = async (stored: Record<string, unknown>) => {
    const app = await usage({ stored }), last = () => [...all(app.tree()).find(node => node.props.label === 'Spent and cost without switching by day')!.children.at(-1)!.children[0]!.children]
      .map(({ props }) => `${props.fill ? 'spent' : 'without'}, ${props.pin.left + props.pin.right} narrower`);
    const week = last(); await app.press('90 days');
    return { week, quarter: last() };
  };
  assert.deepEqual(await columns(moved), { week: ['without, 0 narrower', 'spent, 4 narrower'], quarter: ['without, 0 narrower', 'spent, 0 narrower'] });
  const more = await columns(record(TODAY, { model: 'p/big', costByPrice: '2.8', again: 0, relay: { mode: 'plan', note: null, from: 'p/small', start: 'p/small', deciderUsd: null } }));
  assert.deepEqual(more.quarter, ['spent, 0 narrower', 'without, 0 narrower'], 'switching cost more: the lower outline comes last, or the filled bar would hide it');
});

test('without a Plan model there is nothing to compare with it, and without prices there is no plate of figures', async () => {
  const app = await usage({ stored: moved });
  assert.equal(app.can('Plan model'), false);
  assert.ok(app.tips().includes("Set a Plan model in Relay's settings first."));
  const quiet = await usage(); assert.ok(quiet.sees('Relay moved no chat in this range.'));
  const unread = await usage({ models: { get '/one'(): ReturnType<typeof listed>[] { throw new Error('no list'); } } });
  assert.ok(unread.sees('The model prices could not be read. Refresh to try again.'));
});

test('the small print: since when, whose prices, the credit, and what was counted before this history', async () => {
  const row = { model: 'p/small', messages: 2, requests: 3, input: 1000, output: 200, reasoning: 0, cacheRead: 0, cacheWrite: 0, openCodeUsd: null, byPrice: { input: '0.00015', output: '0.0001', cacheRead: null, cacheWrite: null }, prices: null, pricesFrom: null };
  const app = await usage({ stored: { ...record(TODAY, { pricesFrom: 'artificial-analysis' }), ...record(OLDER), ...KEY, 'relay/usage': { since: '2026-11-01T00:00:00.000Z', rows: [row] } } });
  assert.ok(app.sees(/^Every reply of every chat, Relay on or off\. History since 2026-11-10; records older than 90 days are removed\. \* at public prices/));
  assert.ok(app.texts().includes('$1.06*'));
  assert.ok(app.sees('Prices and index: Artificial Analysis (artificialanalysis.ai)'));
  await app.press('Show Before this history');
  assert.ok(app.sees('3 requests, $0.00025') && app.sees('in 1,000 · out 200 · cache read 0 · cache write 0'), app.texts().join(' | '));
});

test('the usage tab follows the light of the app, and every control has a name of its own', async () => {
  const app = await usage({ stored: { ...moved, ...record(OLDER) } }); await app.press('Show Filters');
  assert.equal(all(app.tree()).find(node => node.props.fill)!.props.fill, '#e3e5e0');
  app.light(true);
  assert.equal(all(app.tree()).find(node => node.props.fill)!.props.fill, '#121315');
  const controls = all(app.tree()).filter(node => node.props.onPress || ['select', 'field'].includes(node.type)), names = controls.map(nameOf);
  assert.deepEqual(names.filter((name, at) => !name || names.indexOf(name) !== at), []);
  assert.ok(texts(app.tree()).length > 40);
});
