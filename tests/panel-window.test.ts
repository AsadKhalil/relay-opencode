import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decision, openApp, type TestApp } from './panel-host.js';

// Relay's part of the window outside its two panels: the pill above the chat box, the commands, and the notices (tests/panel-host.ts).
const JUDGE = { providerID: 'd', id: 'judge', variant: null };
const chosen = { 'relay/settings': { revision: 1, modes: { plan: [], execute: [{ providerID: 'p', id: 'small', variant: null, useFor: '' }], review: [] }, decider: JUDGE } };
const pillOf = (app: TestApp) => { const pill = app.pill(); return pill && [pill.label, pill.tone ?? null, pill.icon ?? null]; };
const lastRow = (app: TestApp) => app.pill()!.rows.find(row => row.id === 'last')!.label;

test('the two commands open and close the two panels', async () => {
  const app = await openApp();
  assert.deepEqual(app.commands(), ['Open Relay', 'Open Relay usage']);
  for (const [command, panel] of [['open', 'models'], ['usage', 'usage']] as const) {
    await app.run(command); assert.equal(app.state(panel), 'visible');
    await app.run(command); assert.equal(app.state(panel), 'closed');
  }
});

test('the pill is not there before Relay has answered, then it turns Relay on and off in this chat', async () => {
  const app = await openApp({ stored: chosen });
  assert.deepEqual(pillOf(app), ['Relay off', null, null]);
  await app.pressPill('toggle');
  assert.deepEqual([app.asked('setRelayChat').at(-1)!.input, pillOf(app)], [{ sessionID: 'ses-1', on: true }, ['Relay on', 'success', null]]);
  await app.pressPill('toggle');
  assert.deepEqual([app.asked('setRelayChat').at(-1)!.input.on, pillOf(app)], [false, ['Relay off', null, null]]);
  const away = await openApp({ stored: chosen, away: ['getRelayChat'] });
  assert.equal(away.pill(), null, 'a server without Relay has no pill');
});

test('without a decider the pill warns, and its row opens the Relay panel', async () => {
  const app = await openApp();
  await app.pressPill('toggle');
  assert.deepEqual(pillOf(app), ['Relay on · no decider', 'warning', 'circle-exclamation']);
  await app.pressPill('decider');
  assert.equal(app.state('models'), 'visible');
});

test('a switch that fails says why, and the pill keeps what is true', async () => {
  const app = await openApp({ stored: chosen });
  app.break('setRelayChat', 0, 'connection refused');
  await app.pressPill('toggle');
  assert.deepEqual([app.toasts, pillOf(app)], [['error: Relay: connection refused'], ['Relay off', null, null]]);
});

test("another chat has its own pill, and never shows the first one's", async () => {
  const app = await openApp({ stored: { ...chosen, 'relay/on/ses-2': true } });
  const slow = app.hold('getRelayChat');
  await app.show('ses-2');
  assert.equal(app.pill(), null);
  await slow.end();
  assert.deepEqual([app.asked('getRelayChat').at(-1)!.input, app.asked('getRelayChat').at(-1)!.directory], [{ sessionID: 'ses-2' }, '/two']);
  await app.show('ses-1');
  assert.deepEqual(pillOf(app), ['Relay off', null, null]);
});

test('the pill follows the chat as it starts and ends its work, and asks nothing in between', async () => {
  const app = await openApp({ stored: chosen });
  assert.equal(lastRow(app), 'No choice in this chat yet.');
  const before = app.sent.length; await app.pass(120_000);
  assert.equal(app.sent.length, before, 'no request while nothing happens');
  app.data.set('relay/decisions', [decision()]);
  await app.work('ses-1', true);
  assert.match(lastRow(app), /^Last choice: Execute, p\/small, 92% sure/);
  await app.work('ses-1', true); await app.work('ses-2', true);
  assert.equal(app.sent.length, before + 1, 'once for the start, and nothing for a chat that is not on the screen');
  app.data.set('relay/decisions', [decision(), decision({ at: '2026-11-24T19:06:00.000Z', mode: 'plan', model: 'p/big', messageID: 'msg-2' })]);
  await app.work('ses-1', false); await app.pass(2500);
  assert.match(lastRow(app), /^Last choice: Plan, p\/big/);
});

test('a notice of the chat on the screen is shown, and the pill is brought up to date', async () => {
  const app = await openApp({ stored: chosen });
  app.data.set('relay/on/ses-1', true);
  await app.event('rpc.relay-opencode.notice', { sessionID: 'ses-1', message: 'Relay is on in this chat.' });
  assert.deepEqual([app.toasts, pillOf(app)], [['info: Relay: Relay is on in this chat.'], ['Relay on', 'success', null]]);
  await app.event('rpc.relay-opencode.notice', { sessionID: 'ses-2', message: 'Elsewhere.' });
  assert.equal(app.toasts.length, 1);
});

test('when the connection comes back, what is on the screen is asked for again', async () => {
  const app = await openApp({ stored: chosen }); await app.open('models');
  const count = (method: string) => app.asked(method).length, before = [count('getRelay'), count('getRelayChat')];
  await app.connection(false);
  assert.deepEqual([count('getRelay'), count('getRelayChat')], before);
  await app.connection(true);
  assert.deepEqual([count('getRelay'), count('getRelayChat')], before.map(times => times + 1));
});
