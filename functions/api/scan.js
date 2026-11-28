// Calcotia free broken link scan - Cloudflare Pages Function.
// POST { url, maxPages } - maxPages capped at 50 on the free plan.
// Free limits respected: small pages only, one request at a time,
// deduped URLs, total fetch budget of 48 subrequests per invocation.
// No em dashes in this file.

const MAX_PAGES = 50;
const FETCH_BUDGET = 48;
const FETCH_TIMEOUT_MS = 8000;
const MAX_PAGE_BYTES = 1000000;

function json(data, status) {
  return new Response(JSON.stringify(data), {
    status: status || 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

function isHttpUrl(s) {
  try {
    const u = new URL(s);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch (e) {
    return false;
  }
}

function normalise(raw) {
  try {
    const u = new URL(raw);
    u.hash = '';
    if (u.pathname !== '/' && u.pathname.endsWith('/')) {
      // keep trailing slash as-is, do not force a change
    }
    return u.toString();
  } catch (e) {
    return null;
  }
}

async function fetchWithTimeout(url, opts) {
  const controller = new AbortController();
  const timer = setTimeout(function () { controller.abort(); }, FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, Object.assign({}, opts || {}, { signal: controller.signal }));
    return res;
  } finally {
    clearTimeout(timer);
  }
}

async function loadDisallowed(origin) {
  const disallowed = [];
  try {
    const res = await fetchWithTimeout(origin + '/robots.txt', { redirect: 'manual' });
    if (!res || !res.ok) return disallowed;
    const text = await res.text();
    let inStar = false;
    const lines = text.split(/\r?\n/);
    for (const line of lines) {
      const clean = line.trim();
      if (/^User-agent:\s*\*/i.test(clean)) { inStar = true; continue; }
      if (/^User-agent:/i.test(clean)) { inStar = false; continue; }
      if (inStar) {
        const m = clean.match(/^Disallow:\s*(\S+)/i);
        if (m && m[1]) disallowed.push(m[1]);
      }
    }
  } catch (e) {
    // robots.txt is best effort, a failure means no disallow list
  }
  return disallowed;
}

function isDisallowed(path, disallowed) {
  for (const rule of disallowed) {
    if (rule === '/') return true;
    if (path === rule || path.startsWith(rule)) return true;
  }
  return false;
}

function extractLinks(html, base) {
  const out = [];
  // Light regex parsing only, to stay inside the 10 ms CPU budget on free.
  const linkRe = /<(a|img|link|script|source)\b[^>]*?(?:href|src)\s*=\s*["']([^"']+)["']/gi;
  let m;
  while ((m = linkRe.exec(html)) !== null) {
    const tag = m[1].toLowerCase();
    const raw = m[2].trim();
    if (!raw) continue;
    if (/^(mailto:|tel:|javascript:|data:|#)/i.test(raw)) continue;
    let resolved = null;
    try {
      resolved = new URL(raw, base);
    } catch (e) {
      continue;
    }
    if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') continue;
    resolved.hash = '';
    out.push({ url: resolved.toString(), type: tag === 'img' ? 'image' : 'link' });
  }
  return out;
}

async function checkLink(url, fetchCount) {
  // Returns { status } - status 0 means the request failed or timed out.
  if (fetchCount.count >= FETCH_BUDGET) return null;
  fetchCount.count += 1;
  try {
    let res = await fetchWithTimeout(url, { method: 'HEAD', redirect: 'manual' });
    if (res && (res.status === 405 || res.status === 501)) {
      if (fetchCount.count >= FETCH_BUDGET) return { status: res.status };
      fetchCount.count += 1;
      res = await fetchWithTimeout(url, { method: 'GET', redirect: 'manual', headers: { Range: 'bytes=0-0' } });
    }
    return { status: res ? res.status : 0 };
  } catch (e) {
    return { status: 0 };
  }
}

export async function onRequestPost(context) {
  let body = {};
  try {
    body = await context.request.json();
  } catch (e) {
    return json({ error: 'Invalid request. Send JSON with a url field.' }, 400);
  }

  let rawUrl = String(body.url || '').trim();
  if (!rawUrl) return json({ error: 'Please enter a website URL.' }, 400);
  if (!/^https?:\/\//i.test(rawUrl)) rawUrl = 'https://' + rawUrl;
  if (!isHttpUrl(rawUrl)) return json({ error: 'Please enter a valid http or https URL.' }, 400);

  let start;
  try {
    start = new URL(rawUrl);
  } catch (e) {
    return json({ error: 'Please enter a valid URL.' }, 400);
  }
  const origin = start.origin;
  const host = start.hostname;

  let maxPages = parseInt(body.maxPages, 10);
  if (!maxPages || maxPages < 1) maxPages = MAX_PAGES;
  if (maxPages > MAX_PAGES) maxPages = MAX_PAGES;

  const fetchCount = { count: 0 };
  const disallowed = await loadDisallowed(origin);
  if (fetchCount.count >= FETCH_BUDGET) {
    return json({ error: 'Scan could not start. The site did not respond in time.' }, 502);
  }

  const queue = [];
  const queued = new Set();
  const visited = new Set();
  const checked = new Map();
  const broken = [];
  const startUrl = normalise(rawUrl);
  queue.push(startUrl);
  queued.add(startUrl);

  let scanned = 0;

  while (queue.length > 0 && scanned < maxPages && fetchCount.count < FETCH_BUDGET) {
    const pageUrl = queue.shift();
    if (visited.has(pageUrl)) continue;
    visited.add(pageUrl);
    let page;
    try {
      page = new URL(pageUrl);
    } catch (e) {
      continue;
    }
    if (page.hostname !== host) continue;
    if (isDisallowed(page.pathname, disallowed)) continue;

    fetchCount.count += 1;
    let res;
    try {
      res = await fetchWithTimeout(pageUrl, { redirect: 'manual' });
    } catch (e) {
      broken.push({ url: pageUrl, status: 0, type: 'page', foundOn: '' });
      continue;
    }
    scanned += 1;
    if (!res) continue;
    if (res.status >= 400) {
      // Do not double-list a URL already reported as a broken link.
      if (!broken.some(function (b) { return b.url === pageUrl; })) {
        broken.push({ url: pageUrl, status: res.status, type: 'page', foundOn: '' });
      }
      continue;
    }
    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    if (contentType.indexOf('text/html') === -1) continue;

    let html = '';
    try {
      const text = await res.text();
      html = text.length > MAX_PAGE_BYTES ? text.slice(0, MAX_PAGE_BYTES) : text;
    } catch (e) {
      continue;
    }

    const links = extractLinks(html, pageUrl);
    for (const item of links) {
      const target = normalise(item.url);
      if (!target) continue;

      // Queue same-domain HTML pages for crawling, within the page cap.
      let targetUrl;
      try { targetUrl = new URL(target); } catch (e) { continue; }
      const isSameDomain = targetUrl.hostname === host;
      const looksHtml = !/\.(css|js|png|jpg|jpeg|gif|webp|svg|ico|pdf|zip|mp4|mp3|woff2?|ttf|eot)(\?|$)/i.test(targetUrl.pathname);
      if (isSameDomain && looksHtml && !visited.has(target) && !queued.has(target) && queue.length + visited.size < maxPages) {
        if (!isDisallowed(targetUrl.pathname, disallowed)) {
          queue.push(target);
          queued.add(target);
        }
      }

      // Check each unique link once.
      if (checked.has(target)) continue;
      checked.set(target, true);
      const result = await checkLink(target, fetchCount);
      if (result === null) break;
      if (result.status >= 400 || result.status === 0) {
        broken.push({ url: target, status: result.status, type: item.type, foundOn: pageUrl });
      }
      if (fetchCount.count >= FETCH_BUDGET) break;
    }
  }

  return json({
    scanned: scanned,
    totalLinks: checked.size,
    broken: broken.slice(0, 200),
    checked: checked.size,
    fetchBudgetHit: fetchCount.count >= FETCH_BUDGET,
  });
}

export async function onRequest(context) {
  if (context.request.method === 'POST') return onRequestPost(context);
  return json({ error: 'Use POST with JSON { url }.' }, 405);
}
