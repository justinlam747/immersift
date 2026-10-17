import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadPreviewEnv } from './preview-env.mjs';
import handler from '../api/waitlist.js';

if (!loadPreviewEnv()) {
  console.warn('Waitlist storage is not configured. Add SUPABASE_URL and SUPABASE_SECRET_KEY to landing-page/.env.local and restart the preview.');
}

const root = resolve(fileURLToPath(new URL('../dist/', import.meta.url)));
const types = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.mjs': 'text/javascript', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.mp4': 'video/mp4' };
const port = Number(process.env.PORT || 4175);
const config = JSON.parse(await readFile(new URL('../vercel.json', import.meta.url), 'utf8'));
createServer(async (req, res) => {
  for (const { key, value } of config.headers[0].headers) res.setHeader(key, value);
  const path = new URL(req.url, `http://127.0.0.1:${port}`).pathname;
  if (path === '/api/waitlist') {
    let raw = '';
    for await (const chunk of req) {
      raw += chunk;
      if (Buffer.byteLength(raw) > 2048) { res.writeHead(413).end(); return; }
    }
    req.body = raw;
    res.status = status => { res.statusCode = status; return res; };
    res.json = data => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(data)); };
    await handler(req, res);
    return;
  }
  let target;
  try { target = resolve(root, `.${decodeURIComponent(path === '/' ? '/index.html' : path)}`); }
  catch { res.writeHead(400).end('Invalid path'); return; }
  if (!target.startsWith(root + sep)) { res.writeHead(403).end(); return; }
  try {
    const body = await readFile(target);
    res.writeHead(200, {
      'Content-Type': extname(target) === '.woff' ? 'font/woff' : types[extname(target)] || 'application/octet-stream',
      'Cache-Control': path.startsWith('/fonts/') ? 'public, max-age=31536000, immutable' : 'public, max-age=0, must-revalidate',
    }).end(body);
  } catch { res.writeHead(404).end('Not found'); }
}).listen(port, '127.0.0.1', () => console.log(`Local: http://127.0.0.1:${port}`));
