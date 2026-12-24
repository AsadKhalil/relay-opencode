import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';

// The lab is JavaScript that Node runs as it is; loaded by its address, because TypeScript has no types for it.
const { labControl } = await import(new URL('../scripts/lab-control.mjs', import.meta.url).href);

test('the lab does a step only with its key, because a web page can send to its port too', async t => {
  const typed: string[] = [], { key, server } = labControl({ type: (text: string) => { typed.push(text); return 'typed'; } });
  server.listen(0, '127.0.0.1'); await once(server, 'listening'); t.after(() => server.close());
  const send = async (path: string) => {
    // What a page may send to another address without the browser asking first.
    const answer = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, { method: 'POST', body: 'hello', headers: { 'Content-Type': 'text/plain', Origin: 'https://example.com' } });
    return [answer.status, (await answer.text()).trim()];
  };
  for (const path of ['/type', '//type', '/x/type', `/${'0'.repeat(32)}/type`]) assert.equal((await send(path))[0], 403, path);
  assert.deepEqual(typed, []);
  assert.deepEqual(await send(`/${key}/type`), [200, 'typed']);
  assert.deepEqual(typed, ['hello']);
  assert.notEqual(labControl({}).key, key, 'another key for each lab');
});
