// The steps of `npm run lab:panel` as requests to /<key>/<step>, with the step's text as the body. Any web page that is open in a browser can send
// requests to a port of this PC, and a step can type, into OpenCode's terminal too. So nothing is done without the key, which only the lab prints.
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';

export function labControl(steps) {
  const key = randomBytes(16).toString('hex');
  const server = createServer((req, res) => {
    const [, given, name] = req.url.split('/');
    if (given !== key) { res.writeHead(403); return res.end('No: the address needs the key that the lab printed.\n'); }
    let body = ''; req.on('data', chunk => { body += chunk; });
    req.on('end', async () => { const step = steps[name]; res.end(`${await (async () => step ? step(body.trim()) : `steps: ${Object.keys(steps).join(', ')}`)().catch(error => `failed: ${error.message}`)}\n`); });
  });
  return { key, server };
}
