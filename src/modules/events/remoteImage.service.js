const dns = require('node:dns').promises;
const net = require('node:net');

const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const MAX_HTML_BYTES = 512 * 1024;
const imageTypes = new Map([
  ['image/png', '.png'], ['image/jpeg', '.jpg'], ['image/gif', '.gif'],
  ['image/webp', '.webp'], ['image/avif', '.avif']
]);

function privateAddress(address) {
  if (net.isIPv4(address)) {
    const [a, b] = address.split('.').map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254)
      || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
      || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  if (net.isIPv6(address)) {
    const value = address.toLowerCase().split('%')[0];
    return value === '::' || value === '::1' || value.startsWith('fc') || value.startsWith('fd')
      || value.startsWith('fe8') || value.startsWith('fe9') || value.startsWith('fea') || value.startsWith('feb')
      || value.startsWith('::ffff:127.') || value.startsWith('::ffff:10.') || value.startsWith('::ffff:192.168.');
  }
  return true;
}

async function validatedUrl(value, lookupImpl = dns.lookup) {
  const url = new URL(String(value || ''));
  if (url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443')) {
    throw new Error('A imagem precisa usar HTTPS público, sem usuário, senha ou porta personalizada.');
  }
  const addresses = await lookupImpl(url.hostname, { all: true, verbatim: true });
  if (!addresses.length || addresses.some(({ address }) => privateAddress(address))) {
    throw new Error('O endereço da imagem não pode apontar para uma rede privada ou reservada.');
  }
  return url;
}

async function readLimited(response, maxBytes) {
  const declared = Number(response.headers.get('content-length') || 0);
  if (declared > maxBytes) throw new Error(`A imagem ultrapassa o limite de ${Math.floor(maxBytes / 1024 / 1024)} MB.`);
  if (!response.body?.getReader) {
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length > maxBytes) throw new Error('O arquivo recebido é grande demais.');
    return buffer;
  }
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel().catch(() => {});
      throw new Error('O arquivo recebido é grande demais.');
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks);
}

function ogImage(html) {
  const tags = String(html).match(/<meta\b[^>]*>/giu) || [];
  for (const tag of tags) {
    const property = tag.match(/(?:property|name)=["']([^"']+)["']/iu)?.[1]?.toLowerCase();
    if (!['og:image', 'twitter:image', 'twitter:image:src'].includes(property)) continue;
    const content = tag.match(/content=["']([^"']+)["']/iu)?.[1];
    if (content) return content.replaceAll('&amp;', '&');
  }
  return null;
}

async function request(url, { fetchImpl, lookupImpl, redirects = 0 }) {
  if (redirects > 3) throw new Error('A imagem redirecionou muitas vezes.');
  const safe = await validatedUrl(url, lookupImpl);
  const response = await fetchImpl(safe, {
    redirect: 'manual',
    signal: AbortSignal.timeout(8_000),
    headers: { Accept: 'image/png,image/jpeg,image/gif,image/webp,image/avif,text/html;q=0.5' }
  });
  if ([301, 302, 303, 307, 308].includes(response.status)) {
    const location = response.headers.get('location');
    if (!location) throw new Error('A imagem retornou um redirecionamento inválido.');
    return request(new URL(location, safe).href, { fetchImpl, lookupImpl, redirects: redirects + 1 });
  }
  if (!response.ok) throw new Error(`Não foi possível baixar a imagem (HTTP ${response.status}).`);
  return { response, url: safe };
}

async function downloadImage(value, {
  fetchImpl = fetch,
  lookupImpl = dns.lookup,
  baseName = 'imagem'
} = {}) {
  let { response, url } = await request(value, { fetchImpl, lookupImpl });
  let type = String(response.headers.get('content-type') || '').split(';')[0].toLowerCase();
  if (type === 'text/html') {
    const html = (await readLimited(response, MAX_HTML_BYTES)).toString('utf8');
    const candidate = ogImage(html);
    if (!candidate) throw new Error('O link abre uma página, mas ela não informa uma imagem para o Discord.');
    ({ response, url } = await request(new URL(candidate, url).href, { fetchImpl, lookupImpl }));
    type = String(response.headers.get('content-type') || '').split(';')[0].toLowerCase();
  }
  const extension = imageTypes.get(type);
  if (!extension) throw new Error('O link não retornou PNG, JPG, GIF, WebP ou AVIF.');
  const attachment = await readLimited(response, MAX_IMAGE_BYTES);
  if (!attachment.length) throw new Error('A imagem recebida está vazia.');
  return { attachment, name: `${baseName}${extension}` };
}

module.exports = { MAX_IMAGE_BYTES, downloadImage, ogImage, privateAddress, validatedUrl };
