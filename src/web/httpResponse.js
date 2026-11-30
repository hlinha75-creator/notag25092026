const fs = require('node:fs');
const path = require('node:path');

const PUBLIC_DIR = path.join(__dirname, 'public');
const MIME_TYPES = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.js': 'text/javascript; charset=utf-8',
  '.png': 'image/png',
  '.webp': 'image/webp'
};

function securityHeaders(isProduction) {
  const headers = {
    'Content-Security-Policy': "default-src 'self'; img-src 'self' https://cdn.discordapp.com https://render.albiononline.com data:; style-src 'self'; script-src 'self'; connect-src 'self'; font-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self' https://discord.com",
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY'
  };
  if (isProduction) headers['Strict-Transport-Security'] = 'max-age=31536000; includeSubDomains';
  return headers;
}

function withUniversalNavigation(body, contentType = '') {
  if (!String(contentType).startsWith('text/html') || !body || !String(body).includes('</body>')) return body;
  const html = Buffer.isBuffer(body) ? body.toString('utf8') : String(body);
  if (html.includes('data-notag-site-nav')) return body;
  return html
    .replace('</head>', '<link rel="stylesheet" href="/assets/site-nav.css?v=20260831-1"></head>')
    .replace('</body>', '<nav class="notag-site-nav" data-notag-site-nav aria-label="Navegação rápida"><button type="button" data-notag-back aria-label="Voltar para a página anterior">← Voltar</button><a href="/" aria-label="Ir para a página inicial">⌂ Início</a></nav><script src="/assets/site-nav.js?v=20260831-1" defer></script></body>');
}

function send(res, status, body, headers = {}, isProduction = false) {
  body = withUniversalNavigation(body, headers['Content-Type']);
  res.writeHead(status, { ...securityHeaders(isProduction), ...headers });
  res.end(body);
}

function redirect(res, location, headers = {}, isProduction = false) {
  send(res, 302, '', { Location: location, ...headers }, isProduction);
}

function json(res, status, value, isProduction, headers = {}) {
  send(res, status, JSON.stringify(value), {
    'Cache-Control': 'private, no-store',
    'Content-Type': 'application/json; charset=utf-8',
    ...headers
  }, isProduction);
}

function serveFile(res, filename, isProduction, cache = 'public, max-age=3600', headers = {}) {
  const fullPath = path.join(PUBLIC_DIR, filename);
  if (!fullPath.startsWith(PUBLIC_DIR) || !fs.existsSync(fullPath)) {
    send(res, 404, 'Não encontrado.', { 'Content-Type': 'text/plain; charset=utf-8' }, isProduction);
    return;
  }
  const ext = path.extname(fullPath).toLowerCase();
  send(res, 200, fs.readFileSync(fullPath), {
    'Cache-Control': cache,
    'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
    ...headers
  }, isProduction);
}

module.exports = { json, redirect, send, serveFile };
