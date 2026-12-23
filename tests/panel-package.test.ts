import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { bundlePanel, panelManifest } from '../scripts/build-panel.js';

// What OpenCode 2.6 loads as Relay's panel: a plugin.toml with one bundled script beside it.
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

test("the panel's manifest carries the package's name and version, and asks for calls to Relay's own server part only", () => {
  assert.equal(pkg.exports['./gui-experimental'], './dist/gui/plugin.toml', 'OpenCode 2.6 refuses anything but a plugin.toml here');
  const lines = panelManifest().trim().split('\n');
  assert.ok(lines.includes(`id = "${pkg.name}"`), 'the calls to the server part go by this id');
  assert.ok(lines.includes(`version = "${pkg.version}"`));
  // 1.22 came with 2.6.4 and is the first with server-rpc.
  assert.ok(lines.includes('contract = "1.22"'));
  assert.deepEqual(lines.filter(line => line.startsWith('capabilities')), ['capabilities = ["server-rpc"]'], 'no right to change chats, files or programs');
});

test("the panel's script holds nothing that OpenCode's panel engine refuses", async () => {
  const code = await bundlePanel();
  assert.ok(Buffer.byteLength(code) < 2 * 1024 * 1024, 'a file over 2 MiB is not loaded');
  assert.deepEqual([...new Set([...code.matchAll(/\brequire\(["']([^"']+)["']\)/g)].map(match => match[1]))].sort(), ['@opencode/plugin', '@opencode/ui'], 'the two modules the app gives; all else is in the file');
  assert.match(code, /\bmodule\.exports\s*=/);
  const refused: [string, RegExp][] = [
    ['Intl, which the engine lacks', /\bIntl\b|\.toLocale/], ["local time: the engine's Date is always UTC", /\.get(?:TimezoneOffset|FullYear|Month|Date|Day|Hours|Minutes)\(/],
    ['private fields and static blocks', /(?:^|[\s.;{])#[a-z_]\w*\s*[(=;]|\bstatic\s*\{/i], ['Symbol keys and Proxy', /\bSymbol\(|\bnew Proxy\b/], ['a page', /\b(?:document|window|localStorage)\./],
    ['what only the server part runs (src/panel/shared.d.ts)', /\b(?:fetch|structuredClone)\b/],
  ];
  for (const [what, shape] of refused) assert.doesNotMatch(code, shape, what);
});
