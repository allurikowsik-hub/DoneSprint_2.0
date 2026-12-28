import dns from 'node:dns/promises';
import net from 'node:net';
import type { UrlInspectionSummary } from '../src/shared/models.js';

const MAX_RESPONSE_BYTES = 200_000;
const FETCH_TIMEOUT_MS = 6500;
const MAX_REDIRECTS = 2;

function isPrivateOrReservedIpv4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true; // link-local & cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  if (a >= 224) return true; // multicast / reserved
  return false;
}

function isPrivateOrReservedIpv6(ip: string): boolean {
  const low = ip.toLowerCase();
  if (low === '::' || low === '::1') return true;
  if (low.startsWith('fe80:') || low.startsWith('fc') || low.startsWith('fd')) return true;
  if (low.startsWith('ff')) return true; // multicast
  if (low.startsWith('::ffff:')) {
    const v4 = low.slice(7);
    if (net.isIPv4(v4)) return isPrivateOrReservedIpv4(v4);
  }
  return false;
}

function isDisallowedHostname(hostname: string): boolean {
  const low = hostname.toLowerCase().trim();
  if (!low) return true;
  if (low === 'localhost' || low.endsWith('.localhost') || low.endsWith('.local') || low.endsWith('.internal')) {
    return true;
  }
  if (net.isIPv4(low)) return isPrivateOrReservedIpv4(low);
  if (net.isIPv6(low)) return isPrivateOrReservedIpv6(low);
  return false;
}

async function assertPublicHttpsUrl(rawUrl: string): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('Invalid URL format.');
  }
  if (parsed.protocol !== 'https:') {
    throw new Error('Only public https:// links can be inspected automatically.');
  }
  if (parsed.username || parsed.password) {
    throw new Error('Links containing credentials are not fetched.');
  }
  if (isDisallowedHostname(parsed.hostname)) {
    throw new Error('Private or local network addresses cannot be inspected.');
  }

  const records = await dns.lookup(parsed.hostname, { all: true });
  if (!records || records.length === 0) {
    throw new Error('Could not resolve host address.');
  }
  for (const rec of records) {
    const blocked =
      rec.family === 4 ? isPrivateOrReservedIpv4(rec.address) : isPrivateOrReservedIpv6(rec.address);
    if (blocked) {
      throw new Error('Blocked non-public destination address.');
    }
  }
  return parsed;
}

async function safeFetchText(
  initialUrl: string,
  headers: Record<string, string> = {}
): Promise<{ ok: boolean; status: number; text: string; contentType: string; finalUrl: string }> {
  let currentUrl = initialUrl;

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const validated = await assertPublicHttpsUrl(currentUrl);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    try {
      const resp = await fetch(validated.toString(), {
        method: 'GET',
        redirect: 'manual',
        headers: {
          'User-Agent': 'DoneSprint-ProofVerifier/1.0 (+https://github.com)',
          ...headers,
        },
        signal: controller.signal,
      });

      if (resp.status >= 300 && resp.status < 400) {
        const loc = resp.headers.get('location');
        if (!loc || hop === MAX_REDIRECTS) {
          return { ok: false, status: resp.status, text: '', contentType: '', finalUrl: currentUrl };
        }
        currentUrl = new URL(loc, validated).toString();
        continue;
      }

      const contentType = (resp.headers.get('content-type') || '').toLowerCase();
      if (!resp.ok) {
        return { ok: false, status: resp.status, text: '', contentType, finalUrl: currentUrl };
      }

      const reader = resp.body?.getReader();
      if (!reader) {
        return { ok: true, status: resp.status, text: '', contentType, finalUrl: currentUrl };
      }
      const chunks: Uint8Array[] = [];
      let received = 0;
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        if (value) {
          const remaining = MAX_RESPONSE_BYTES - received;
          if (remaining <= 0) {
            await reader.cancel().catch(() => undefined);
            break;
          }
          chunks.push(value.byteLength > remaining ? value.slice(0, remaining) : value);
          received += Math.min(value.byteLength, remaining);
        }
      }
      const text = Buffer.concat(chunks.map((c) => Buffer.from(c))).toString('utf-8');
      return { ok: true, status: resp.status, text, contentType, finalUrl: currentUrl };
    } finally {
      clearTimeout(timer);
    }
  }

  return { ok: false, status: 0, text: '', contentType: '', finalUrl: currentUrl };
}

function stripHtmlToText(html: string): { title: string; text: string } {
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const rawTitle = titleMatch ? titleMatch[1] : '';
  const cleaned = html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim();
  const title = rawTitle.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim().slice(0, 120);
  return { title, text: cleaned.slice(0, 3200) };
}

async function inspectGitHubUrl(parsed: URL): Promise<UrlInspectionSummary> {
  const parts = parsed.pathname.split('/').filter(Boolean);
  const owner = parts[0];
  const repo = parts[1]?.replace(/\.git$/i, '');

  if (!owner || !repo || !/^[A-Za-z0-9_.-]+$/.test(owner) || !/^[A-Za-z0-9_.-]+$/.test(repo)) {
    return {
      url: parsed.toString(),
      kind: 'unavailable',
      accessible: false,
      title: 'GitHub link',
      excerpt: '',
      note: 'URL did not match a public repository, commit, pull request, or file path.',
    };
  }

  const ghHeaders = { Accept: 'application/vnd.github+json' };

  // Commit URL: /owner/repo/commit/sha
  if (parts[2] === 'commit' && parts[3] && /^[A-Fa-f0-9]{6,40}$/.test(parts[3])) {
    const apiUrl = `https://api.github.com/repos/${owner}/${repo}/commits/${parts[3]}`;
    const res = await safeFetchText(apiUrl, ghHeaders);
    if (!res.ok) {
      return {
        url: parsed.toString(),
        kind: 'unavailable',
        accessible: false,
        title: `GitHub commit ${owner}/${repo}`,
        excerpt: '',
        note: res.status === 404 ? 'Commit not found or repository is private.' : `GitHub returned HTTP ${res.status}.`,
      };
    }
    const data = JSON.parse(res.text) as {
      commit?: { message?: string; author?: { name?: string; date?: string } };
      files?: Array<{ filename?: string; additions?: number; deletions?: number }>;
    };
    const fileLines = (data.files || [])
      .slice(0, 12)
      .map((f) => `${f.filename || 'file'} (+${f.additions ?? 0}/-${f.deletions ?? 0})`)
      .join(', ');
    const message = String(data.commit?.message || '').trim().slice(0, 600);
    return {
      url: parsed.toString(),
      kind: 'github_commit',
      accessible: true,
      title: `Commit in ${owner}/${repo} (${parts[3].slice(0, 7)})`,
      excerpt: `Message: ${message}\nAuthor: ${data.commit?.author?.name || 'unknown'} · ${data.commit?.author?.date || ''}\nChanged files: ${fileLines || 'none listed'}`.slice(0, 2200),
      note: `Public GitHub commit verified (${(data.files || []).length} file(s) changed).`,
    };
  }

  // Pull request URL: /owner/repo/pull/123
  if (parts[2] === 'pull' && parts[3] && /^\d+$/.test(parts[3])) {
    const apiUrl = `https://api.github.com/repos/${owner}/${repo}/pulls/${parts[3]}`;
    const res = await safeFetchText(apiUrl, ghHeaders);
    if (!res.ok) {
      return {
        url: parsed.toString(),
        kind: 'unavailable',
        accessible: false,
        title: `GitHub PR #${parts[3]}`,
        excerpt: '',
        note: res.status === 404 ? 'Pull request not found or repository is private.' : `GitHub returned HTTP ${res.status}.`,
      };
    }
    const data = JSON.parse(res.text) as {
      title?: string;
      state?: string;
      merged?: boolean;
      body?: string;
      changed_files?: number;
      commits?: number;
    };
    return {
      url: parsed.toString(),
      kind: 'github_pr',
      accessible: true,
      title: `PR #${parts[3]}: ${String(data.title || '').slice(0, 90)}`,
      excerpt: `State: ${data.merged ? 'merged' : data.state || 'unknown'} · Commits: ${data.commits ?? 0} · Files changed: ${data.changed_files ?? 0}\n${String(data.body || '').trim().slice(0, 1800)}`,
      note: 'Public GitHub pull request inspected.',
    };
  }

  // File blob URL: /owner/repo/blob/branch/path...
  if (parts[2] === 'blob' && parts.length >= 5) {
    const ref = parts[3];
    const filePath = parts.slice(4).join('/');
    const rawUrl = `https://raw.githubusercontent.com/${owner}/${repo}/${ref}/${filePath}`;
    const res = await safeFetchText(rawUrl);
    if (!res.ok) {
      return {
        url: parsed.toString(),
        kind: 'unavailable',
        accessible: false,
        title: filePath,
        excerpt: '',
        note: res.status === 404 ? 'File not found or repository is private.' : `GitHub raw returned HTTP ${res.status}.`,
      };
    }
    return {
      url: parsed.toString(),
      kind: 'github_file',
      accessible: true,
      title: `${owner}/${repo}/${filePath}`,
      excerpt: res.text.trim().slice(0, 3200),
      note: `Public GitHub file fetched (${res.text.length} chars read).`,
    };
  }

  // Repository root: /owner/repo
  const repoRes = await safeFetchText(`https://api.github.com/repos/${owner}/${repo}`, ghHeaders);
  if (!repoRes.ok) {
    return {
      url: parsed.toString(),
      kind: 'unavailable',
      accessible: false,
      title: `${owner}/${repo}`,
      excerpt: '',
      note: repoRes.status === 404 ? 'Repository not found or is private.' : `GitHub returned HTTP ${repoRes.status}.`,
    };
  }
  const repoData = JSON.parse(repoRes.text) as {
    full_name?: string;
    description?: string;
    language?: string;
    updated_at?: string;
    pushed_at?: string;
  };
  const readmeRes = await safeFetchText(`https://api.github.com/repos/${owner}/${repo}/readme`, {
    Accept: 'application/vnd.github.raw+json',
  });
  const readmeExcerpt = readmeRes.ok ? readmeRes.text.trim().slice(0, 2200) : '';
  return {
    url: parsed.toString(),
    kind: 'github_repo',
    accessible: true,
    title: repoData.full_name || `${owner}/${repo}`,
    excerpt: `Description: ${repoData.description || 'None'}\nLanguage: ${repoData.language || 'Unknown'} · Last push: ${repoData.pushed_at || repoData.updated_at || 'Unknown'}${readmeExcerpt ? `\n\nREADME excerpt:\n${readmeExcerpt}` : ''}`,
    note: readmeExcerpt ? 'Public GitHub repository & README fetched.' : 'Public GitHub repository metadata fetched.',
  };
}

async function inspectSingleUrl(rawUrl: string): Promise<UrlInspectionSummary> {
  try {
    const parsed = await assertPublicHttpsUrl(rawUrl);
    const host = parsed.hostname.toLowerCase();
    if (host === 'github.com' || host === 'www.github.com') {
      return await inspectGitHubUrl(parsed);
    }

    const res = await safeFetchText(parsed.toString(), {
      Accept: 'text/html,text/plain,text/markdown;q=0.9,*/*;q=0.1',
    });
    if (!res.ok) {
      return {
        url: rawUrl,
        kind: 'unavailable',
        accessible: false,
        title: parsed.hostname,
        excerpt: '',
        note:
          res.status === 401 || res.status === 403
            ? 'Page requires sign-in or blocks automated access. Attach a screenshot or pasted excerpt.'
            : `Could not fetch public page (HTTP ${res.status || 'unreachable'}).`,
      };
    }

    const isHtml = res.contentType.includes('text/html') || /<html|<body|<head/i.test(res.text.slice(0, 400));
    const isText =
      isHtml ||
      res.contentType.includes('text/plain') ||
      res.contentType.includes('text/markdown') ||
      res.contentType.includes('application/json');

    if (!isText) {
      return {
        url: rawUrl,
        kind: 'unavailable',
        accessible: false,
        title: parsed.hostname,
        excerpt: '',
        note: `Unsupported content type (${res.contentType || 'binary'}). Upload a PDF/image or paste an excerpt.`,
      };
    }

    const parsedPage = isHtml ? stripHtmlToText(res.text) : { title: parsed.hostname, text: res.text.trim().slice(0, 3200) };
    if (parsedPage.text.length < 40) {
      return {
        url: rawUrl,
        kind: 'unavailable',
        accessible: false,
        title: parsedPage.title || parsed.hostname,
        excerpt: parsedPage.text,
        note: 'Page returned very little readable text (likely app-rendered or auth-gated). Attach a screenshot instead.',
      };
    }

    return {
      url: rawUrl,
      kind: 'webpage',
      accessible: true,
      title: parsedPage.title || parsed.hostname,
      excerpt: parsedPage.text,
      note: 'Public webpage text fetched for verification.',
    };
  } catch (err) {
    return {
      url: rawUrl,
      kind: 'unavailable',
      accessible: false,
      title: rawUrl,
      excerpt: '',
      note: err instanceof Error ? err.message : 'Unable to inspect URL.',
    };
  }
}

export async function inspectProofUrls(urls: string[]): Promise<UrlInspectionSummary[]> {
  if (!urls || urls.length === 0) return [];
  const subset = urls.slice(0, 4);
  return Promise.all(subset.map((u) => inspectSingleUrl(u)));
}
