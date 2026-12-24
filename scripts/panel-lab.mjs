// Relay's panel in the real OpenCode Desktop, to look at a change and to take pictures: this build in an isolated server with mock models, and the
// app in its own test mode, which opens no window. Every folder is under a scratch root; no real profile, key or model is involved. It never ships.
//
//   npm run build && RELAY_SMOKE_CLI=<opencode 2.6.4 or newer> RELAY_LAB_APP=<opencode-desktop of the same version, a copy of its own> npm run lab:panel
//
// The app loads this folder, so a new build shows after /open. With `-- --packed` it gets the packed build instead, installed as npm does it.
// RELAY_LAB_HOST=127.0.0.2 makes the app take the server for one on another computer: it counts only localhost, 127.0.0.1 and ::1 as this one.
// It prints a port on 127.0.0.1. Each step is one request with its text as the body: curl 127.0.0.1:<port>/click -d "Add a model to Plan"
//   /click <a label or a part of it>, or =<a whole id>      /type <text>   /key ctrl+shift+p   /scroll down 690 900 5   /move 10 10
//   /see <text>   what is on the screen and holds it        /shot <name>  a picture; it prints where
//   /look {"theme":"dark","w":920,"h":1300,"scale":2}      for the next /open       /open  the app afresh       /stop
//   /restart 5   OpenCode's server afresh, as after a crash, five seconds later
// Seen working on Windows only (2.6.7, 23 Dec 2026).
import { execFile as execFileCallback, spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer as createHttpServer } from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { OpenCode } from '@opencode/client/promise';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..'), { RELAY_SMOKE_CLI: cli, RELAY_LAB_APP: app } = process.env;
if (!cli || !app || !existsSync(join(repo, 'dist/gui/init.js'))) throw new Error('Run `npm run build` first, and set RELAY_SMOKE_CLI and RELAY_LAB_APP');
const { RelayRpc } = await import('../dist/rpc.js');
const execFile = promisify(execFileCallback), sleep = ms => new Promise(done => setTimeout(done, ms));
const free = async () => { const l = createServer(); l.listen(0, '127.0.0.1'); await once(l, 'listening'); const { port } = l.address(); await new Promise(done => l.close(done)); return port; };
const root = await mkdtemp(join(tmpdir(), 'relay-lab-')), project = join(root, 'project'), home = join(root, 'home'), windows = process.platform === 'win32';
for (const name of ['project', 'home/AppData/Roaming', 'home/AppData/Local', 'tmp', 'config', 'data', 'cache', 'state', 'app', 'drive']) await mkdir(join(root, name), { recursive: true });

// ---- the mock provider: every model answers in one line, and the decision model goes by a word of the message ----
const mock = createHttpServer((req, res) => {
  let body = ''; req.on('data', chunk => { body += chunk; });
  req.on('end', () => {
    const input = JSON.parse(body || '{}');
    if (req.url.endsWith('/systemone')) {
      const said = /The person's message: \\"(.*?)\\"/.exec(body)?.[1] ?? '', mode = /\b(review|check)\b/i.test(said) ? 'review' : /\b(add|build|fix|rename)\b/i.test(said) ? 'execute' : 'plan';
      const answers = Object.fromEntries(Object.entries(input.questions ?? {}).map(([name, question]) => {
        const keys = Object.keys(question.criteria ?? {}), choice = name === 'mode' ? mode : name.endsWith('_size') ? 'small' : keys[0];
        return [name, { type: 'choice', choice, probabilities: Object.fromEntries(keys.map(key => [key, key === choice ? 0.95 : 0.05 / Math.max(1, keys.length - 1)])), confidence: 0.95 }];
      }));
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ model: input.model, answers, usage: { input_tokens: 400, output_tokens: 30, cost: 0 } }));
    }
    const send = (choice, more = {}) => res.write(`data: ${JSON.stringify({ id: 'lab', object: 'chat.completion.chunk', created: 1, model: input.model, choices: [{ index: 0, ...choice }], ...more })}\n\n`);
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
    send({ delta: { role: 'assistant', content: `A mock answer from ${input.model}.` }, finish_reason: null });
    send({ delta: {}, finish_reason: 'stop' }, { usage: { prompt_tokens: 12_000, completion_tokens: 400, total_tokens: 12_400, prompt_tokens_details: { cached_tokens: 9000 } } });
    res.end('data: [DONE]\n\n');
  });
});
const mockPort = await free(); mock.listen(mockPort, '127.0.0.1'); await once(mock, 'listening');

// ---- the project and the isolated server ----
const passed = names => Object.fromEntries(names.filter(name => process.env[name]).map(name => [name, process.env[name]]));
const env = {
  ...passed(['PATH', 'SystemRoot', 'COMSPEC', 'windir', 'PATHEXT', 'LANG', 'DISPLAY', 'WAYLAND_DISPLAY', 'XDG_RUNTIME_DIR']), HOME: home, USERPROFILE: home, APPDATA: join(home, 'AppData/Roaming'), LOCALAPPDATA: join(home, 'AppData/Local'),
  TEMP: join(root, 'tmp'), TMP: join(root, 'tmp'), TMPDIR: join(root, 'tmp'), XDG_CONFIG_HOME: join(root, 'config'), XDG_DATA_HOME: join(root, 'data'), XDG_CACHE_HOME: join(root, 'cache'), XDG_STATE_HOME: join(root, 'state'),
  GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: windows ? 'NUL' : '/dev/null', OPENCODE_DISABLE_AUTOUPDATE: '1', OPENCODE_SERVER_PASSWORD: `lab-${process.pid}-${Date.now()}`, LAB_API_KEY: 'synthetic-key-not-real',
};
await execFile('git', ['-C', project, 'init', '-q'], { env }); await writeFile(join(project, '.gitignore'), 'node_modules\n');
let plugin = repo.replaceAll('\\', '/');
if (process.argv.includes('--packed')) {
  const npm = (args, cwd) => execFile(windows ? 'npm.cmd' : 'npm', args, { cwd, shell: windows, timeout: 600_000 }), [pack] = JSON.parse((await npm(['pack', '--json', '--pack-destination', root], repo)).stdout);
  await writeFile(join(project, 'package.json'), JSON.stringify({ name: 'lab-project', private: true }));
  await npm(['install', '--ignore-scripts', '--no-audit', '--no-fund', join(root, pack.filename)], project); plugin = './node_modules/relay-opencode';
}
const cost = (input, output, read, write) => ({ input, output, cache: { read, write } }), efforts = ['low', 'medium', 'high'].map(id => ({ id, settings: { reasoningEffort: id } }));
const provider = models => ({ package: '@ai-sdk/openai-compatible', env: ['LAB_API_KEY'], settings: { baseURL: `http://127.0.0.1:${mockPort}/v1` }, models });
const chat = (name, ...prices) => ({ name, variants: efforts, limit: { context: 1_000_000, output: 32_000 }, cost: cost(...prices) });
await writeFile(join(project, 'opencode.json'), JSON.stringify({
  update: 'disable', plugins: [plugin], disabled_providers: ['opencode'], model: 'sample-a/claude-opus-5.6',
  providers: {
    'sample-a': provider({ 'claude-opus-5.6': chat('Claude Opus 5.6', 4, 20, 0.2, 5), 'claude-sonnet-5.5': chat('Claude Sonnet 5.5', 2, 10, 0.1, 2.5) }),
    'sample-b': provider({
      'kimi-k3.1-pro': chat('Kimi K3.1 Pro', 2, 10, 0.2, 0), 'glm-5.3-flash': chat('GLM-5.3-Flash', 0.15, 0.5, 0.03, 0),
      'judge-1': { name: 'Judge 1', type: 'decision', package: '@opencode/ai/providers/openai-compatible/decisions', limit: { context: 32_000, output: 1000 }, cost: cost(0.1, 0, 0, 0) },
    }),
  },
}));
const port = await free(), host = process.env.RELAY_LAB_HOST ?? '127.0.0.1', url = `http://${host}:${port}`;
let log = '', desktop, socket, server;
const serve = () => {
  server = spawn(cli, ['serve', '--hostname', host, '--port', String(port)], { cwd: project, env, stdio: ['ignore', 'pipe', 'pipe'] });
  for (const stream of [server.stdout, server.stderr]) stream.on('data', chunk => { log = (log + chunk).slice(-4000); });
};
serve();
const stop = async code => {
  for (const child of [desktop, server]) if (child && child.exitCode === null) { const gone = once(child, 'exit'); child.kill(); await Promise.race([gone, sleep(5000)]); }
  await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 }).catch(error => console.warn(`Could not remove ${root}: ${error?.code ?? error}`));
  process.exit(code);
};
const relay = OpenCode.make({ baseUrl: url, headers: { authorization: `Basic ${Buffer.from(`opencode:${env.OPENCODE_SERVER_PASSWORD}`).toString('base64')}` } }).rpc(RelayRpc), options = { location: { directory: project } };
for (const until = Date.now() + 120_000; ; await sleep(400)) {
  try { if ((await relay.listModels({}, options)).models.some(model => model.id === 'glm-5.3-flash' && model.enabled)) break; } catch { /* not up yet */ }
  if (server.exitCode !== null || Date.now() > until) { console.error(`OpenCode did not come up with Relay:\n${log}`); await stop(1); }
}
const of = (name, variant = null, useFor = '') => ({ providerID: name.split('/')[0], id: name.split('/')[1], variant, useFor }), { useFor: _line, ...decider } = of('sample-b/judge-1');
await relay.saveRelay({ revision: 0, decider, modes: {
  plan: [of('sample-a/claude-opus-5.6', 'high', 'hard design and architecture'), of('sample-a/claude-sonnet-5.5', 'medium', 'everyday plans and questions')],
  execute: [of('sample-b/glm-5.3-flash'), of('sample-b/kimi-k3.1-pro', 'low')], review: [of('sample-a/claude-sonnet-5.5', 'high')],
} }, options);

// ---- the app, driven over the socket of its test mode ----
const look = { w: 920, h: 1300, scale: 1, theme: 'light' }, waiting = new Map(); let calls = 0;
const drive = (method, params = {}) => new Promise((done, no) => {
  const id = ++calls, late = setTimeout(() => { waiting.delete(id); no(new Error(`${method}: no answer in 20 s`)); }, 20_000);
  waiting.set(id, ({ error, result }) => { clearTimeout(late); waiting.delete(id); if (error) no(new Error(error.message)); else done(result); });
  socket.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
});
const open = async () => {
  if (desktop && desktop.exitCode === null) { const gone = once(desktop, 'exit'); desktop.kill(); await gone; }
  // A new port each time: the last one can still be taken for a moment.
  const ui = `ws://127.0.0.1:${await free()}`; let said = '';
  await writeFile(join(root, 'drive/lab.json'), JSON.stringify({ endpoints: { ui }, viewport: { cols: look.w, rows: look.h }, display: { scale: look.scale, theme: look.theme } }));
  desktop = spawn(app, ['--server', url, '--directory', project], { cwd: root, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...env, OPENCODE_DRIVE: 'lab', DRIVE_REGISTRY_DIR: join(root, 'drive'), RUNE_DIRS_ROOT: join(root, 'app'), OPENCODE_CONFIG_DIR: join(root, 'config/opencode') } });
  for (const stream of [desktop.stdout, desktop.stderr]) stream.on('data', chunk => { said = (said + chunk).slice(-2000); });
  for (const until = Date.now() + 40_000; ; await sleep(300)) {
    if (desktop.exitCode !== null || Date.now() > until) throw new Error(`The app did not open: ${said}`);
    socket = new WebSocket(ui);
    if (await new Promise(done => { socket.onopen = () => done(true); socket.onerror = () => done(false); })) break;
  }
  socket.onmessage = ({ data }) => { const answer = JSON.parse(data); waiting.get(answer.id)?.(answer); };
  await drive('simulation.handshake', { client: { name: 'relay-lab', version: '1' }, offeredVersions: [1], expectedRole: 'ui', requiredCapabilities: [] });
};
const find = async text => {
  const whole = text.startsWith('='), want = whole ? text.slice(1) : text.toLowerCase();
  return (await drive('ui.snapshot')).nodes.filter(({ id, label }) => [id, label].some(value => typeof value === 'string' && (whole ? value === want : value.toLowerCase().includes(want))));
};
const steps = {
  see: async text => (await find(text)).map(({ id, label, role }) => `${role ?? '-'}  ${label ?? '-'}  =${id}`).join('\n') || 'nothing',
  click: async text => {
    const hits = await find(text), same = ({ label }) => label?.toLowerCase() === text.toLowerCase(), hit = hits.find(node => same(node) && node.role === 'button') ?? hits.find(same) ?? hits[0];
    if (!hit) return `nothing on the screen holds "${text}"`;
    await drive('ui.click', { target: hit.element, x: 0, y: 0, semantic: { id: hit.id } }); return `clicked ${hit.label ?? hit.id}`;
  },
  type: text => drive('ui.type', { text }).then(() => 'typed'),
  key: async text => { for (const chord of text.split(/\s+/)) { const held = chord.split('+'), key = held.pop(); await drive('ui.press', { key, modifiers: Object.fromEntries(held.map(name => [name, true])) }); await sleep(60); } return 'pressed'; },
  scroll: async text => { const [direction, x, y, times = 5] = text.split(/\s+/); for (let i = 0; i < Number(times); i++) await drive('ui.mouse', { action: 'scroll', direction, x: Number(x), y: Number(y) }); return 'scrolled'; },
  move: async text => { const [x, y] = text.split(/\s+/).map(Number); await drive('ui.mouse', { action: 'move', x, y }); return 'moved'; },
  shot: async text => { const file = join(tmpdir(), 'relay-lab-shots', `${text.replace(/[^\w-]/g, '') || 'shot'}.png`); await mkdir(dirname(file), { recursive: true }); await writeFile(file, Buffer.from((await drive('ui.captureImage')).data, 'base64')); return file; },
  look: text => JSON.stringify(Object.assign(look, JSON.parse(text))),
  open: () => open().then(() => 'open'),
  restart: async text => { const gone = once(server, 'exit'); server.kill(); await gone; await sleep(1000 * Number(text || 0)); serve(); return 'started again'; },
  stop: () => { setTimeout(stop, 100, 0); return 'stopping'; },
};
const control = createHttpServer((req, res) => {
  let body = ''; req.on('data', chunk => { body += chunk; });
  req.on('end', async () => { const step = steps[req.url.slice(1)]; res.end(`${await (async () => step ? step(body.trim()) : `steps: ${Object.keys(steps).join(', ')}`)().catch(error => `failed: ${error.message}`)}\n`); });
});
try { await open(); } catch (error) { console.error(error.message); await stop(1); }
const controlPort = await free(); control.listen(controlPort, '127.0.0.1');
console.log(`Relay's panel in ${app}\nsteps on http://127.0.0.1:${controlPort}: press Enable first (/click Enable), send a message, then /key ctrl+shift+p, /type Open Relay, /key Enter\nit ends after an hour, with /stop, or with Ctrl+C`);
process.on('SIGINT', () => { void stop(0); }); setTimeout(stop, 3_600_000, 0);
