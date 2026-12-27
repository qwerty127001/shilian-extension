/**
 * Cloud-drive / music share link detection. Pure string + URL logic, no
 * network or DOM access. Domains and formats follow the public upstream
 * project qaiu/netdisk-fast-download (PanDomainTemplate).
 */
import type { NetdiskTone, RawNetdiskCandidate } from './types';
import { hashString } from './url';

/** Fields returned by `detectNetdisk`; the scanner adds foundBy/title/frameUrl. */
export type DetectedNetdisk = Omit<RawNetdiskCandidate, 'foundBy' | 'title' | 'frameUrl'>;

interface ProviderDef {
  provider: string;
  providerName: string;
  badge: string;
  tone: NetdiskTone;
  /** Whether a bare `p` query parameter is an extraction code (ctfile only). */
  pIsPwd?: boolean;
  match: (url: URL, host: string) => boolean;
}

/* ------------------------------------------------------------------ */
/* host / path helpers                                                 */
/* ------------------------------------------------------------------ */

/** True when `host` equals `domain` or is any subdomain of it. */
function isHostOrSub(host: string, domain: string): boolean {
  return host === domain || host.endsWith('.' + domain);
}

/** True when `host` equals any entry or is a subdomain of one. */
function hostInSet(host: string, domains: ReadonlySet<string>): boolean {
  if (domains.has(host)) return true;
  let dot = host.indexOf('.');
  while (dot > 0) {
    if (domains.has(host.slice(dot + 1))) return true;
    dot = host.indexOf('.', dot + 1);
  }
  return false;
}

/** Path has something after the slash (`/` alone does not count). */
function hasPathText(url: URL): boolean {
  const trimmed = url.pathname.replace(/\/+$/, '');
  return trimmed.length > 1;
}

/** Path starts with `prefix` and has a non-empty remainder. */
function hasPrefixKey(pathname: string, prefix: string): boolean {
  if (!pathname.startsWith(prefix)) return false;
  return pathname.slice(prefix.length).replace(/^\/+|\/+$/g, '').length > 0;
}

/* ------------------------------------------------------------------ */
/* provider whitelists                                                 */
/* ------------------------------------------------------------------ */

/** All lanzou mirror hosts (base domains; subdomains are accepted). */
const LANZOU_HOSTS: ReadonlySet<string> = new Set([
  'lanzoul.com',
  'lanzouh.com',
  'lanosso.com',
  'lanpv.com',
  'bakstotre.com',
  'lanzouo.com',
  'lanzov.com',
  'lanpw.com',
  'ulanzou.com',
  'lanzouf.com',
  'lanzn.com',
  'lanzouj.com',
  'lanzouk.com',
  'lanzouq.com',
  'lanzouv.com',
  'lanzoue.com',
  'lanzouw.com',
  'lanzoub.com',
  'lanzouu.com',
  'lanwp.com',
  'lanzouy.com',
  'lanzoup.com',
  'woozooo.com',
  'lanzv.com',
  'dmpdmp.com',
  'lanrar.com',
  'webgetstore.com',
  'lanzb.com',
  'lanzoux.com',
  'lanzout.com',
  'lanzouc.com',
  'lanzoui.com',
  'lanzoug.com',
  'lanzoum.com',
  't-is.cn',
]);

/** 文叔叔 mirrors: base domains (www optional) plus f.wsNN.cn. */
const WENSHUSHU_HOSTS: ReadonlySet<string> = new Set([
  'wenshushu.cn',
  'wenshushu.com',
  'wenxiaozhan.net',
  'wenxiaozhan.cn',
  'wenxiaozhan.com',
  'wss.show',
  'wss.email',
  'wss.cc',
  'wss.pet',
  'wss.ink',
  'wss.zone',
  'ws28.cn',
  'ws59.cn',
  'wss1.cn',
]);

const CTFILE_HOSTS: ReadonlySet<string> = new Set([
  'ctfile.com',
  '545c.com',
  'u062.com',
  'ghpym.com',
  '474b.com',
]);

const YSEPAN_BASES: readonly string[] = [
  'ysepan.com',
  'ys168.com',
  'cccpan.com',
  'ysupan.com',
  'uupan.net',
  'ysok.net',
];

function isFeijipanHost(host: string): boolean {
  return (
    host === 'share.feijipan.com' ||
    host === 'www.feijipan.com' ||
    host === 'feijipan.com' ||
    host === 'www.feijix.com' ||
    host === 'feijix.com'
  );
}

function isPan123Host(host: string): boolean {
  if (isHostOrSub(host, '123pan.com') || isHostOrSub(host, '123pan.cn')) return true;
  if (isHostOrSub(host, '123panpay.com')) return true;
  // 123xxx.com mirror domains, e.g. www.123865.com / www.123278.com.
  return /(?:^|\.)123\d{3}\.com$/.test(host);
}

function isPan123SharePath(pathname: string): boolean {
  if (hasPrefixKey(pathname, '/s/') || hasPrefixKey(pathname, '/123pan/')) return true;
  // Root-level legacy key such as /lN7UVv-pbYJ or /lN7UVv-pbYJ.html.
  return /^\/[A-Za-z0-9]+-[A-Za-z0-9]+(?:\.html)?$/.test(pathname);
}

function isWenshushuHost(host: string): boolean {
  const bare = host.startsWith('www.') ? host.slice(4) : host;
  if (WENSHUSHU_HOSTS.has(bare)) return true;
  return /^(?:f|www)\.ws\d{2}\.cn$/.test(host);
}

/** 永硕 E 盘: exactly one non-reserved user subdomain under a known base. */
function getYsepanSpace(host: string): string | null {
  for (const base of YSEPAN_BASES) {
    if (!host.endsWith('.' + base)) continue;
    const label = host.slice(0, -(base.length + 1));
    if (!label || label.includes('.')) return null;
    if (!/^[a-z0-9-]+$/.test(label)) return null;
    if (label === 'www' || label === 'zy' || label === 'ht' || label === 'api') return null;
    if (/^c\d+$/.test(label)) return null;
    if (label.startsWith('ys-')) return null;
    return label;
  }
  return null;
}

/** 移动云云空间: the query lives in the hash route (`#/yunpanProxy?...`). */
function isEcpanShare(url: URL): boolean {
  const hash = url.hash.startsWith('#') ? url.hash.slice(1) : '';
  if (hash.includes('yunpanProxy')) {
    const qAt = hash.indexOf('?');
    if (qAt >= 0) {
      const params = new URLSearchParams(hash.slice(qAt + 1));
      const data = params.get('data');
      if (data && data.trim() && params.get('isShare') === '1') return true;
    }
  }
  // Encoded-route form: /web/%23/yunpanProxy?path=...&data=...&isShare=1
  if (url.pathname.includes('yunpanProxy')) {
    const params = url.searchParams;
    const data = params.get('data');
    if (data && data.trim() && params.get('isShare') === '1') return true;
  }
  return false;
}

function isChaoxingShare(url: URL): boolean {
  if (/^\/external\/m\/file\/\w+/.test(url.pathname)) return true;
  if (url.pathname === '/v2/external/resourceDetail.html') {
    const id = url.searchParams.get('objectId');
    return !!(id && id.trim());
  }
  return false;
}

/** 网易云音乐: both `#/song?id=` hash routes and `/song?id=` pages. */
function isNeteaseSong(url: URL): boolean {
  const path = url.pathname;
  if (/^\/(?:m\/)?song\/?$/.test(path)) {
    const id = url.searchParams.get('id');
    if (id && id.trim()) return true;
  }
  const hash = url.hash.startsWith('#') ? url.hash.slice(1) : '';
  const qAt = hash.indexOf('?');
  if (qAt < 0) return false;
  const route = hash.slice(0, qAt).replace(/^\/+|\/+$/g, '');
  if (route !== 'song' && route !== 'm/song') return false;
  const params = new URLSearchParams(hash.slice(qAt + 1));
  const id = params.get('id');
  return !!(id && id.trim());
}

function isQqMusicHost(host: string): boolean {
  return host === 'y.qq.com' || host.endsWith('.y.qq.com');
}

function isQqMusicShare(url: URL): boolean {
  if (/^\/base\/fcgi-bin\/u\/?$/.test(url.pathname)) {
    const key = url.searchParams.get('__');
    if (key && key.trim()) return true;
  }
  if (/^\/n\/ryqq\/songDetail\/[^/]+\/?$/.test(url.pathname)) return true;
  return false;
}

function isKugouShare(url: URL): boolean {
  const path = url.pathname;
  if (/^\/song\.html\/?$/.test(path)) {
    const id = url.searchParams.get('id');
    return !!(id && id.trim());
  }
  if (/^\/share\/[^/]+\.html\/?$/.test(path)) return true;
  if (/^\/mixsong\/[^/]+?\/?$/.test(path)) return true;
  return false;
}

/* ------------------------------------------------------------------ */
/* provider table (first match wins)                                   */
/* ------------------------------------------------------------------ */

const PROVIDERS: readonly ProviderDef[] = [
  {
    provider: 'ilanzou',
    providerName: '蓝奏云优享',
    badge: '优享',
    tone: 'sky',
    match: (url, host) => isHostOrSub(host, 'ilanzou.com') && hasPrefixKey(url.pathname, '/s/'),
  },
  {
    provider: 'lanzou',
    providerName: '蓝奏云',
    badge: '蓝奏',
    tone: 'sky',
    match: (url, host) => hostInSet(host, LANZOU_HOSTS) && hasPathText(url),
  },
  {
    provider: 'quark',
    providerName: '夸克网盘',
    badge: '夸克',
    tone: 'violet',
    match: (url, host) => host === 'pan.quark.cn' && hasPrefixKey(url.pathname, '/s/'),
  },
  {
    provider: 'uc',
    providerName: 'UC网盘',
    badge: 'UC',
    tone: 'orange',
    match: (url, host) =>
      (host === 'fast.uc.cn' || host === 'drive.uc.cn') && hasPrefixKey(url.pathname, '/s/'),
  },
  {
    provider: 'pan123',
    providerName: '123网盘',
    badge: '123',
    tone: 'sky',
    match: (url, host) => isPan123Host(host) && isPan123SharePath(url.pathname),
  },
  {
    provider: 'feijipan',
    providerName: '小飞机网盘',
    badge: '飞机',
    tone: 'sky',
    match: (url, host) => isFeijipanHost(host) && hasPrefixKey(url.pathname, '/s/'),
  },
  {
    provider: 'fangcloud',
    providerName: '亿方云',
    badge: '亿方',
    tone: 'sky',
    match: (url, host) =>
      (isHostOrSub(host, 'fangcloud.com') || isHostOrSub(host, 'fangcloud.cn')) &&
      /^\/(?:h5\/)?(?:s|share|sharing)\/[^/]+/.test(url.pathname),
  },
  {
    provider: 'ecpan',
    providerName: '移动云空间',
    badge: '移动',
    tone: 'teal',
    match: (url, host) => (host === 'www.ecpan.cn' || host === 'ecpan.cn') && isEcpanShare(url),
  },
  {
    provider: 'lenovo',
    providerName: '联想乐云',
    badge: '乐云',
    tone: 'sky',
    match: (url, host) =>
      host === 'lecloud.lenovo.com' &&
      (hasPrefixKey(url.pathname, '/share/') || hasPrefixKey(url.pathname, '/mshare/')),
  },
  {
    provider: 'wenshushu',
    providerName: '文叔叔',
    badge: '文叔',
    tone: 'orange',
    match: (url, host) => isWenshushuHost(host) && hasPrefixKey(url.pathname, '/f/'),
  },
  {
    provider: 'ctfile',
    providerName: '城通网盘',
    badge: '城通',
    tone: 'slate',
    pIsPwd: true,
    match: (url, host) =>
      hostInSet(host, CTFILE_HOSTS) && /^\/(?:f|file|d)\/[A-Za-z0-9_-]+\/?$/.test(url.pathname),
  },
  {
    provider: 'ysepan',
    providerName: '永硕E盘',
    badge: '永硕',
    tone: 'green',
    match: (_url, host) => getYsepanSpace(host) !== null,
  },
  {
    provider: 'qqmail',
    providerName: 'QQ邮箱云盘',
    badge: 'QQ邮',
    tone: 'sky',
    match: (url, host) => {
      if (host !== 'wx.mail.qq.com' && host !== 'iwx.mail.qq.com') return false;
      if (url.pathname === '/s') {
        const key = url.searchParams.get('k');
        return !!(key && key.trim());
      }
      return url.pathname === '/ftn/download' && url.search.length > 1;
    },
  },
  {
    provider: 'qqfile',
    providerName: 'QQ闪传',
    badge: '闪传',
    tone: 'sky',
    match: (url, host) => host === 'qfile.qq.com' && hasPrefixKey(url.pathname, '/q/'),
  },
  {
    provider: 'feishu',
    providerName: '飞书云盘',
    badge: '飞书',
    tone: 'sky',
    match: (url, host) => {
      if (!host.endsWith('.feishu.cn')) return false;
      const tenant = host.slice(0, -'.feishu.cn'.length);
      if (!tenant || tenant.includes('.')) return false;
      return /^\/(?:file|drive\/folder)\/[A-Za-z0-9_-]+\/?$/.test(url.pathname);
    },
  },
  {
    provider: 'wps',
    providerName: 'WPS云文档',
    badge: 'WPS',
    tone: 'rose',
    match: (url, host) => isHostOrSub(host, 'kdocs.cn') && hasPrefixKey(url.pathname, '/l/'),
  },
  {
    provider: 'chaoxing',
    providerName: '超星云盘',
    badge: '超星',
    tone: 'violet',
    match: (url, host) =>
      (host === 'pan-yz.chaoxing.com' || host === 'pan-yz.cldisk.com') && isChaoxingShare(url),
  },
  {
    provider: 'googledrive',
    providerName: 'Google Drive',
    badge: 'G盘',
    tone: 'green',
    match: (url, host) =>
      isHostOrSub(host, 'drive.google.com') &&
      /^\/file\/d\/[A-Za-z0-9_-]+(?:\/|$)/.test(url.pathname),
  },
  {
    provider: 'onedrive',
    providerName: 'OneDrive',
    badge: 'OD',
    tone: 'sky',
    match: (url, host) => (host === '1drv.ms' || host === 'www.1drv.ms') && hasPathText(url),
  },
  {
    provider: 'dropbox',
    providerName: 'Dropbox',
    badge: 'Drop',
    tone: 'sky',
    match: (url, host) => {
      if (host !== 'www.dropbox.com' && host !== 'dropbox.com') return false;
      if (!/^\/scl\/fi\/[^/]+\//.test(url.pathname)) return false;
      const key = url.searchParams.get('rlkey');
      return !!(key && key.trim());
    },
  },
  {
    provider: 'icloud',
    providerName: 'iCloud',
    badge: 'iC',
    tone: 'sky',
    match: (url, host) =>
      (host === 'www.icloud.com' ||
        host === 'icloud.com' ||
        host === 'www.icloud.com.cn' ||
        host === 'icloud.com.cn') &&
      /^\/iclouddrive\/[A-Za-z0-9_=-]+/.test(url.pathname),
  },
  {
    provider: 'netease',
    providerName: '网易云音乐',
    badge: '网易',
    tone: 'rose',
    match: (url, host) => {
      if (host === '163cn.tv' || host === 'www.163cn.tv') return hasPathText(url);
      if (host === 'music.163.com' || host === 'y.music.163.com') return isNeteaseSong(url);
      return false;
    },
  },
  {
    provider: 'qqmusic',
    providerName: 'QQ音乐',
    badge: 'Q音',
    tone: 'green',
    match: (url, host) => isQqMusicHost(host) && isQqMusicShare(url),
  },
  {
    provider: 'kugou',
    providerName: '酷狗音乐',
    badge: '酷狗',
    tone: 'sky',
    match: (url, host) => isHostOrSub(host, 'kugou.com') && isKugouShare(url),
  },
  {
    provider: 'kuwo',
    providerName: '酷我音乐',
    badge: '酷我',
    tone: 'amber',
    match: (url, host) =>
      isHostOrSub(host, 'kuwo.cn') && /^\/(?:newh5app\/)?play_detail\/[^/]+\/?$/.test(url.pathname),
  },
  {
    provider: 'migu',
    providerName: '咪咕音乐',
    badge: '咪咕',
    tone: 'rose',
    match: (url, host) =>
      host === 'music.migu.cn' && /^\/v3\/music\/song\/[^/]+\/?$/.test(url.pathname),
  },
  // ---- Optional extras that the upstream open-source parser also accepts. ----
  {
    provider: 'pan115',
    providerName: '115网盘',
    badge: '115',
    tone: 'sky',
    match: (url, host) =>
      (isHostOrSub(host, '115.com') || isHostOrSub(host, 'anxia.com')) &&
      hasPrefixKey(url.pathname, '/s/'),
  },
  {
    provider: 'cowtransfer',
    providerName: '奶牛快传',
    badge: '奶牛',
    tone: 'teal',
    match: (url, host) =>
      (host === 'cowtransfer.com' || /^[a-z0-9-]+\.cowtransfer\.com$/.test(host)) &&
      hasPrefixKey(url.pathname, '/s/'),
  },
  {
    provider: 'vyuyun',
    providerName: '微雨云存储',
    badge: '微雨',
    tone: 'violet',
    match: (url, host) =>
      (host === 'www.vyuyun.com' || host === 'vyuyun.com') &&
      /^\/s\/[A-Za-z0-9_-]+(?:\/file)?\/?$/.test(url.pathname),
  },
  {
    provider: 'cloudreve',
    providerName: 'Cloudreve',
    badge: 'CR',
    tone: 'violet',
    match: (url, host) =>
      (host === 'pan.huang1111.cn' || host === 'pan.seeoss.com') &&
      hasPrefixKey(url.pathname, '/s/'),
  },
];

/* ------------------------------------------------------------------ */
/* password parameter handling                                         */
/* ------------------------------------------------------------------ */

const PWD_PARAM_KEYS: ReadonlySet<string> = new Set(['pwd', 'password', 'passcode']);

function isCtfileHost(host: string): boolean {
  return hostInSet(host, CTFILE_HOSTS);
}

/**
 * Remove extraction-code parameters from a parameter list. `p` is only treated
 * as a password for the ctfile family. Returns whether anything was removed and
 * the first non-empty value. Business params (rlkey, __, data, k, ...) are kept.
 */
function stripPwdParams(params: URLSearchParams, allowP: boolean): { removed: boolean; pwd: string } {
  let removed = false;
  let pwd = '';
  const keys: string[] = [];
  params.forEach((value, key) => {
    const lower = key.toLowerCase();
    if (PWD_PARAM_KEYS.has(lower) || (allowP && lower === 'p')) {
      keys.push(key);
      removed = true;
      const trimmed = value.trim();
      if (!pwd && trimmed) pwd = trimmed;
    }
  });
  for (const key of keys) params.delete(key);
  return { removed, pwd };
}

/** Strip hash-embedded query password params, leaving the rest of the hash intact. */
function stripHashPwd(url: URL, allowP: boolean): { removed: boolean; pwd: string } {
  if (!url.hash || !url.hash.includes('?')) return { removed: false, pwd: '' };
  const rawHash = url.hash.slice(1);
  const qAt = rawHash.indexOf('?');
  const route = rawHash.slice(0, qAt);
  const params = new URLSearchParams(rawHash.slice(qAt + 1));
  const result = stripPwdParams(params, allowP);
  if (!result.removed) return result;
  const rest = params.toString();
  url.hash = rest ? `#${route}?${rest}` : route ? `#${route}` : '';
  return result;
}

/** Move pwd/password/passcode (+ ctfile `p`) out of the URL into `pwd`. */
function extractShareUrl(url: URL, allowP: boolean): { url: string; pwd: string } {
  const fromSearch = stripPwdParams(url.searchParams, allowP);
  const fromHash = stripHashPwd(url, allowP);
  const pwd = fromSearch.pwd || fromHash.pwd || '';
  return { url: url.href, pwd };
}

/* ------------------------------------------------------------------ */
/* public API                                                          */
/* ------------------------------------------------------------------ */

/**
 * Detect a supported cloud-drive / music share link. The returned URL is the
 * normalized share URL with extraction-code query params moved into `pwd`;
 * every other query param and hash fragment is preserved.
 */
export function detectNetdisk(rawUrl: string, base?: string): DetectedNetdisk | null {
  if (typeof rawUrl !== 'string') return null;
  const text = rawUrl.trim();
  if (!text) return null;
  let url: URL;
  try {
    url = base ? new URL(text, base) : new URL(text);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  const host = url.hostname.toLowerCase().replace(/\.+$/, '');
  const def = PROVIDERS.find((candidate) => candidate.match(url, host));
  if (!def) return null;
  const { url: shareUrl, pwd } = extractShareUrl(url, !!def.pIsPwd);
  return {
    url: shareUrl,
    pwd,
    provider: def.provider,
    providerName: def.providerName,
    badge: def.badge,
    tone: def.tone,
  };
}

// ---------------------------------------------------------------------------
// Extraction-code parsing — keep this O(n) on every input.
//
// The previous pattern chained several `\s*` quantifiers around optional
// separators. On "提取码" + many spaces + ": a" the engine had exponentially
// many ways to split the spaces between those quantifiers before failing.
// Fix (two layers):
//   1. extractPassword() collapses every whitespace run to one ordinary space
//      and caps the normalized length before matching. Extraction only ever
//      accepted whitespace at these separator positions, so collapsing does
//      not change which code is extracted.
//   2. After collapsing, a whitespace run is at most one space, so the bounded
//      ` ?` below is equivalent to the old `\s*` — and every quantifier in the
//      patterns is bounded (`?` or `{2,16}`). There is no unbounded repetition
//      left to partition, so matching is linear in the input length.
// ---------------------------------------------------------------------------

const PASSWORD_CODE = '([A-Za-z0-9]{2,16})(?![A-Za-z0-9])';
const OPENERS = '["\'“”‘’「」『』【\\[（(]?';
const CN_AFTER_LABEL = ' ?(?:为|是)? ?[:：=＝]? ?[】\\]）)]? ?';
const EN_AFTER_LABEL = ' ?[:：=＝] ?';

const STRONG_PASSWORD_RE = new RegExp(
  '(?:(?:提取密码|提取码|访问密码|访问码|分享密码|分享码|口令)' +
    CN_AFTER_LABEL +
    '|(?<![A-Za-z0-9_])(?:passcode|password|pwd)' +
    EN_AFTER_LABEL +
    ')' +
    OPENERS +
    PASSWORD_CODE,
  'i',
);

// Bare 密码 is weaker: try explicit labels first so "解压密码：xxx 提取码：abcd"
// yields the share code rather than the archive password.
const GENERIC_PASSWORD_RE = new RegExp('(?:密码)' + CN_AFTER_LABEL + OPENERS + PASSWORD_CODE, 'i');

/** Normalized characters scanned for a code; normal UI text is far shorter. */
const MAX_PASSWORD_TEXT_LENGTH = 16384;

/**
 * Extract an extraction/access code from arbitrary text. Only 2–16 ASCII
 * alphanumerics are accepted and the code must not be part of a longer token.
 * Explicit labels (提取码/访问码/分享密码/口令/passcode/password/pwd) win over a
 * bare 密码. Whitespace is collapsed and the input length is capped before the
 * bounded-quantifier patterns run, keeping the worst case linear.
 */
export function extractPassword(text: string): string {
  if (typeof text !== 'string' || !text) return '';
  const normalized = text.replace(/\s+/g, ' ').slice(0, MAX_PASSWORD_TEXT_LENGTH);
  const strong = STRONG_PASSWORD_RE.exec(normalized);
  if (strong && strong[1]) return strong[1];
  const generic = GENERIC_PASSWORD_RE.exec(normalized);
  return generic && generic[1] ? generic[1] : '';
}

/**
 * Canonical share identity used for ids: extraction-code params are removed
 * (same rules as detectNetdisk), query params sorted, path trailing slash
 * trimmed; the hash is kept verbatim because many providers carry share data
 * in it (ecpan, NetEase, iCloud, kugou).
 */
function normalizeShareIdentity(raw: string): string {
  if (typeof raw !== 'string') return '';
  const text = raw.trim();
  if (!text) return '';
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return text;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return text;
  const host = url.hostname.toLowerCase().replace(/\.+$/, '');
  const allowP = isCtfileHost(host);
  stripPwdParams(url.searchParams, allowP);
  stripHashPwd(url, allowP);
  url.searchParams.sort();
  if (url.pathname.length > 1) url.pathname = url.pathname.replace(/\/+$/, '') || '/';
  return url.href;
}

/** Stable 16-hex id of a share, independent of its extraction code. */
export function makeNetdiskId(shareUrl: string): string {
  return hashString(normalizeShareIdentity(shareUrl));
}

/** Parse-record cache key: hash(`${shareUrl}\n${pwd}`). */
export function makeParseKey(shareUrl: string, pwd: string): string {
  return hashString(`${shareUrl ?? ''}\n${pwd ?? ''}`);
}
