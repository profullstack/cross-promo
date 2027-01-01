// Builds src/network.js: every Profullstack site in a host list that answers
// 200, with the name and one-line pitch taken from the site itself (its
// <title> and meta/og description). Nothing is invented here: a site with no
// description gets its title, and a site that does not answer 200 is left out.
//
//   node scripts/build-network.js ~/list.txt            check hosts not yet in the cache
//   node scripts/build-network.js ~/list.txt --recheck  check every host again
//
// Results are cached in scripts/network-status.json (status, final URL, title,
// description, checked_at) so each host is fetched once; curated entries in
// src/catalog.js `properties` win over scraped copy.

import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import catalog from '../src/catalog.js';

const listPath = process.argv[2];
if (!listPath) {
  console.error('usage: node scripts/build-network.js <hosts.txt> [--recheck]');
  process.exit(2);
}
const recheck = process.argv.includes('--recheck');
const cachePath = new URL('./network-status.json', import.meta.url);
const cache = existsSync(cachePath) ? JSON.parse(readFileSync(cachePath, 'utf8')) : {};

// Retired or not ours to promote (cross-promo rules): never in the rotation.
const NEVER = new Set([
  'submitfleet.pwa.pit.world',
  'agenticjobs.pwa.pit.world',
  'c0upons.pwa.pit.world',
  'c0upons-bbs.pwa.pit.world',
  'typeheard.pwa.pit.world',
  'feedback.profullstack.com',
]);

const hosts = [...new Set(readFileSync(listPath, 'utf8').split(/\s+/).map((h) => h.trim().toLowerCase()).filter(Boolean))];

const decode = (s) =>
  s
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)));

function meta(html, key) {
  const re = new RegExp(`<meta[^>]+(?:name|property)=["']${key}["'][^>]*>`, 'i');
  const tag = html.match(re)?.[0];
  return tag ? decode(tag.match(/content=["']([^"']*)["']/i)?.[1] ?? '').trim() : '';
}

async function check(host) {
  try {
    const res = await fetch(`https://${host}/`, {
      redirect: 'follow',
      headers: { 'user-agent': 'Mozilla/5.0 (compatible; profullstack-cross-promo/1.0; +https://profullstack.com)', accept: 'text/html' },
      signal: AbortSignal.timeout(15000),
    });
    const html = res.ok ? (await res.text()).slice(0, 200000) : '';
    return {
      status: res.status,
      final_url: res.url,
      title: decode(html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? '').replace(/\s+/g, ' ').trim(),
      description: meta(html, 'description') || meta(html, 'og:description'),
      checked_at: new Date().toISOString(),
    };
  } catch (e) {
    return { status: 0, error: String(e?.cause?.code ?? e?.name ?? e).slice(0, 80), checked_at: new Date().toISOString() };
  }
}

const todo = hosts.filter((h) => recheck || !cache[h]);
let i = 0;
await Promise.all(
  Array.from({ length: 12 }, async () => {
    while (i < todo.length) {
      const h = todo[i++];
      cache[h] = await check(h);
      process.stderr.write(`${cache[h].status} ${h}\n`);
    }
  }),
);
writeFileSync(cachePath, JSON.stringify(Object.fromEntries(Object.entries(cache).sort()), null, 2) + '\n');

/** "BufferOverride | where humans and agents debug" -> "BufferOverride" */
function nameFrom(title, host) {
  const first = title.split(/\s+(?:[|\u2013\u2014\-\u00b7\u25b8]|::)\s+|:\s+/)[0].trim();
  return first && first.length <= 32 ? first : host;
}

// Placeholders and login walls: nothing to tell a reader about yet.
const PLACEHOLDER = /coming soon|is coming\b|^sign in\b/i;

/** Stable small hash (same as src/index.js) so the rotation order mixes kinds of site. */
function hash(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

/** Clean a scraped description: no em dashes, one line, at most ~160 chars on a word boundary. */
export function tidy(s) {
  let t = s.replace(/\s*[\u2014\u2013]\s*/g, ', ').replace(/\s+/g, ' ').trim();
  if (t.length > 160) {
    const cut = t.slice(0, 160);
    const stop = cut.lastIndexOf('. ');
    t = stop > 60 ? cut.slice(0, stop + 1) : cut.replace(/\s+\S*$/, '').replace(/[,;:]$/, '') + '...';
  }
  return t;
}

function curated(host) {
  for (const [id, p] of Object.entries(catalog.properties)) {
    if (id.includes('/')) continue; // a page, not a site
    const names = [id, ...(p.aliases ?? [])];
    try {
      names.push(new URL(p.href).hostname);
    } catch {}
    if (names.includes(host)) return p;
  }
  return null;
}

const network = [];
const skipped = [];
for (const host of hosts) {
  const c = cache[host];
  if (NEVER.has(host)) {
    skipped.push(`${host} (retired)`);
    continue;
  }
  if (!c || c.status !== 200) {
    skipped.push(`${host} (${c?.status || c?.error || 'unchecked'})`);
    continue;
  }
  const cur = curated(host);
  if (!cur && (PLACEHOLDER.test(c.title) || PLACEHOLDER.test(c.description))) {
    skipped.push(`${host} (placeholder: ${c.title.slice(0, 40)})`);
    continue;
  }
  const name = cur?.name ?? nameFrom(c.title, host);
  // Only the site's own description is used as a pitch; a title alone says too little.
  const pitch = cur?.pitch ?? (c.description ? tidy(c.description) : '');
  // Two hosts serving the same site (Moshpit name + alias): keep one, remember the other.
  const twin = network.find((n) => n.name === name && n.pitch === pitch);
  if (twin) {
    (twin.aliases ??= []).push(host);
    skipped.push(`${host} (same site as ${twin.id})`);
    continue;
  }
  network.push({ id: host, name, href: cur?.href?.startsWith(`https://${host}`) ? cur.href : `https://${host}`, pitch });
}
network.sort((a, b) => hash(a.id) - hash(b.id) || a.id.localeCompare(b.id));

const src = `// GENERATED by scripts/build-network.js from the Profullstack site list: every
// site that answered 200 when last checked, with its own title and description.
// Do not edit by hand; curated copy lives in catalog.js \`properties\`.
export default ${JSON.stringify(network, null, 2)};
`;
writeFileSync(new URL('../src/network.js', import.meta.url), src);
console.log(`network: ${network.length} live of ${hosts.length}; skipped ${skipped.length}`);
for (const s of skipped) console.log(`  skip ${s}`);
