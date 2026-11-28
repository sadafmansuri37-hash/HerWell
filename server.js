'use strict';
// HerWell: static site + AI assistant proxy. Zero dependencies (Node 18+).
const http = require('http'), fs = require('fs'), path = require('path');
const { SYSTEM, INSURANCE } = require('./assistant-prompt');

const PORT = process.env.PORT === undefined ? 3000 : Number(process.env.PORT);
const KEY = process.env.ANTHROPIC_API_KEY || '';
const BASE = (process.env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com').replace(/\/$/, '');
const MODEL = process.env.ANTHROPIC_MODEL || 'claude-sonnet-5-5';
const PER_MIN = Number(process.env.RATE_LIMIT_PER_MIN) || 10;
const PER_DAY = Number(process.env.DAILY_LIMIT_PER_IP) || 60;
const TRUST_PROXY = process.env.TRUST_PROXY === '1';
// Folder layout: either public/index.html (zip layout) or a single index.html next to server.js (flat layout).
const PUBLIC_DIR = path.join(__dirname, 'public');
const PUBLIC = fs.existsSync(PUBLIC_DIR) ? PUBLIC_DIR : null;
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8' };

const SECURITY = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy': "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'",
};

// In-memory rate limiting per IP. Use Redis or your CDN's limiter if you run several servers.
const hits = new Map();
function clientIp(req) {
  if (TRUST_PROXY) { const x = req.headers['x-forwarded-for']; if (x) return String(x).split(',')[0].trim(); }
  return req.socket.remoteAddress || 'unknown';
}
function limited(ip) {
  const now = Date.now();
  const day = (hits.get(ip) || []).filter(t => now - t < 86400000);
  const min = day.filter(t => now - t < 60000);
  if (min.length >= PER_MIN || day.length >= PER_DAY) { hits.set(ip, day); return true; }
  day.push(now); hits.set(ip, day); return false;
}
setInterval(() => { const now = Date.now(); for (const [k, v] of hits) { const d = v.filter(t => now - t < 86400000); d.length ? hits.set(k, d) : hits.delete(k); } }, 600000).unref();

function send(res, code, obj, extra) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...SECURITY, ...extra });
  res.end(JSON.stringify(obj));
}

function readBody(req, max) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', c => { size += c.length; if (size > max) { reject(Object.assign(new Error('too large'), { status: 413 })); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function validate(b) {
  if (!b || typeof b !== 'object') return 'Invalid request.';
  if (b.mode !== 'general' && b.mode !== 'insurance') return 'Invalid mode.';
  const m = b.messages;
  if (!Array.isArray(m) || m.length < 1 || m.length > 9) return 'Invalid messages.';
  for (let i = 0; i < m.length; i++) {
    const x = m[i];
    if (!x || typeof x.content !== 'string') return 'Invalid message.';
    const want = i % 2 === 0 ? 'user' : 'assistant';
    if (x.role !== want) return 'Messages must alternate, starting with the user.';
    const t = x.content.trim();
    if (!t || t.length > (want === 'user' ? 500 : 2500)) return 'Message length not allowed.';
  }
  if (m[m.length - 1].role !== 'user') return 'The last message must be from the user.';
  return null;
}

async function askClaude(mode, messages) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 25000);
  try {
    const r = await fetch(BASE + '/v1/messages', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': KEY, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({
        model: MODEL, max_tokens: 500,
        system: SYSTEM + (mode === 'insurance' ? INSURANCE : ''),
        messages: messages.map(x => ({ role: x.role, content: x.content.trim() })),
      }),
      signal: ctl.signal,
    });
    if (!r.ok) { const e = new Error('upstream ' + r.status); e.upstream = r.status; throw e; }
    const j = await r.json();
    const text = (j.content || []).filter(c => c.type === 'text').map(c => c.text).join('\n').trim();
    if (!text) throw new Error('empty reply');
    return text;
  } finally { clearTimeout(timer); }
}

async function handleAssistant(req, res) {
  if (!KEY) return send(res, 503, { error: 'Assistant is not configured.' });
  if (limited(clientIp(req))) return send(res, 429, { error: 'Too many questions. Please wait and try again.' }, { 'Retry-After': '60' });
  let body;
  try { body = JSON.parse(await readBody(req, 20000)); }
  catch (e) { return send(res, e.status || 400, { error: 'Invalid request.' }); }
  const bad = validate(body);
  if (bad) return send(res, 400, { error: bad });
  // Privacy: message contents are never logged.
  try { send(res, 200, { text: await askClaude(body.mode, body.messages) }); }
  catch (e) { console.error('assistant error:', e.upstream || e.name); send(res, 502, { error: 'The assistant could not answer right now.' }); }
}

function serveStatic(req, res) {
  let p;
  try { p = decodeURIComponent(new URL(req.url, 'http://x').pathname); } catch { res.writeHead(400); return res.end(); }
  if (p.includes('\0')) { res.writeHead(400); return res.end(); }
  if (p.endsWith('/')) p += 'index.html';
  let file;
  if (PUBLIC) {
    file = path.normalize(path.join(PUBLIC, p));
    if (!file.startsWith(PUBLIC + path.sep)) { res.writeHead(403); return res.end(); }
  } else {
    // Flat layout: serve only index.html, never other files in the project folder.
    file = p === '/index.html' ? path.join(__dirname, 'index.html') : null;
    if (!file) { res.writeHead(404, { 'Content-Type': 'text/plain', ...SECURITY }); return res.end('Not found'); }
  }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain', ...SECURITY }); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': file.endsWith('.html') ? 'no-cache' : 'public, max-age=3600', ...SECURITY });
    res.end(data);
  });
}

const server = http.createServer((req, res) => {
  const url = req.url.split('?')[0];
  if (url === '/api/health' && req.method === 'GET') return send(res, 200, { ok: true, assistant: Boolean(KEY) });
  if (url === '/api/assistant') {
    if (req.method !== 'POST') return send(res, 405, { error: 'Method not allowed.' }, { Allow: 'POST' });
    return handleAssistant(req, res);
  }
  if (url.startsWith('/api/')) return send(res, 404, { error: 'Not found.' });
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); return res.end(); }
  serveStatic(req, res);
});
server.listen(PORT, () => console.log('HerWell listening on port ' + server.address().port + (KEY ? '' : ' (assistant disabled: ANTHROPIC_API_KEY not set)')));
