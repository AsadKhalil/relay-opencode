// Builds Relay's panel for OpenCode 2.6 into dist/gui: one CommonJS file, and the plugin.toml that OpenCode reads. Run by `npm run build`.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = fileURLToPath(new URL('..', import.meta.url));

/** The panel's script as text. ES2021 and CommonJS are what the engine takes; the app itself gives the two @opencode modules. The tests load this too. */
export async function bundlePanel(): Promise<string> {
  const { outputFiles } = await build({
    absWorkingDir: root, entryPoints: ['src/panel/main.ts'], bundle: true, write: false, format: 'cjs', platform: 'neutral', target: 'es2021',
    external: ['@opencode/plugin', '@opencode/ui'], legalComments: 'none', logLevel: 'warning', logOverride: { 'commonjs-variable-in-esm': 'silent' }, tsconfig: 'src/panel/tsconfig.json',
  });
  return outputFiles[0]!.text;
}

/** The manifest. Contract 1.22 came with OpenCode 2.6.4 and is the first with `server-rpc`, the one right the panel needs. */
export function panelManifest(): string {
  const { name, version } = JSON.parse(readFileSync(`${root}/package.json`, 'utf8')) as { name: string; version: string };
  return [`id = "${name}"`, 'name = "Relay"', `version = "${version}"`, 'contract = "1.22"',
    'description = "Choose the models for Plan, Execute and Review, turn Relay on in a chat, and see what each model used"', 'capabilities = ["server-rpc"]', ''].join('\n');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  mkdirSync(`${root}/dist/gui`, { recursive: true });
  const code = await bundlePanel();
  writeFileSync(`${root}/dist/gui/init.js`, code);
  writeFileSync(`${root}/dist/gui/plugin.toml`, panelManifest());
  console.log(`dist/gui: init.js ${(Buffer.byteLength(code) / 1024).toFixed(1)} kB, plugin.toml`);
}
