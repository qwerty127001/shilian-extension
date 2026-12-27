/**
 * Pure URL / resource classification helpers shared by the scanner, background
 * worker and UI. No DOM or network access: safe in window, worker and Node.
 */
import type { ResourceKind } from './types';

export interface ClassifyHint {
  requestType?: string;
  mime?: string;
  domKind?: ResourceKind;
}

const HTTP_PROTOCOLS: ReadonlySet<string> = new Set(['http:', 'https:']);
const RESOURCE_PROTOCOLS: ReadonlySet<string> = new Set(['http:', 'https:', 'ws:', 'wss:']);
const MAX_DISPLAY_NAME = 140;

/**
 * Deterministic 16-character lowercase hex digest (64-bit prefix of the
 * cyrb128 state). Pure integer math, identical in browsers, workers and Node.
 */
export function hashString(input: string): string {
  const str = typeof input === 'string' ? input : String(input ?? '');
  let h1 = 1779033703;
  let h2 = 3144134277;
  let h3 = 1013904242;
  let h4 = 2773480762;
  for (let i = 0; i < str.length; i++) {
    const k = str.charCodeAt(i);
    h1 = h2 ^ Math.imul(h1 ^ k, 597399067);
    h2 = h3 ^ Math.imul(h2 ^ k, 2869860233);
    h3 = h4 ^ Math.imul(h3 ^ k, 951274213);
    h4 = h1 ^ Math.imul(h4 ^ k, 2716044179);
  }
  h1 = Math.imul(h3 ^ (h1 >>> 18), 597399067);
  h2 = Math.imul(h4 ^ (h2 >>> 22), 2869860233);
  h3 = Math.imul(h1 ^ (h3 >>> 17), 951274213);
  h4 = Math.imul(h2 ^ (h4 >>> 19), 2716044179);
  h1 ^= h2 ^ h3 ^ h4;
  h2 ^= h1;
  h3 ^= h1;
  h4 ^= h1;
  return (
    (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0')
  );
}

/**
 * Normalize a network resource URL: only http/https/ws/wss, relative input is
 * resolved against `base`; the fragment is dropped. Anything else returns null.
 */
export function normalizeResourceUrl(raw: string, base?: string): string | null {
  if (typeof raw !== 'string') return null;
  const text = raw.trim();
  if (!text) return null;
  let url: URL;
  try {
    url = base ? new URL(text, base) : new URL(text);
  } catch {
    return null;
  }
  if (!RESOURCE_PROTOCOLS.has(url.protocol)) return null;
  url.hash = '';
  return url.href;
}

/** Hash-less http(s) page URL, or '' when the input is not a valid http(s) URL. */
export function normalizePageUrl(raw: string): string {
  if (typeof raw !== 'string') return '';
  const text = raw.trim();
  if (!text) return '';
  try {
    const url = new URL(text);
    if (!HTTP_PROTOCOLS.has(url.protocol)) return '';
    url.hash = '';
    return url.href;
  } catch {
    return '';
  }
}

/** True for a syntactically valid absolute http(s) URL. */
export function isDirectHttpUrl(raw?: string | null): boolean {
  if (typeof raw !== 'string') return false;
  const text = raw.trim();
  if (!text) return false;
  try {
    const url = new URL(text);
    return HTTP_PROTOCOLS.has(url.protocol);
  } catch {
    return false;
  }
}

/** True when the page/frame URL is something the extension may scan (http/https). */
export function isScannableUrl(raw?: string | null): boolean {
  return isDirectHttpUrl(raw);
}

/** Lowercase extension without dot or query/hash, or '' when there is none. */
export function fileExtension(raw: string): string {
  if (typeof raw !== 'string') return '';
  const text = raw.trim();
  if (!text) return '';
  let path = text;
  try {
    path = new URL(text).pathname;
  } catch {
    // Relative or malformed: strip hash first, then query.
    const hashAt = path.indexOf('#');
    if (hashAt >= 0) path = path.slice(0, hashAt);
    const queryAt = path.indexOf('?');
    if (queryAt >= 0) path = path.slice(0, queryAt);
  }
  const base = path.split(/[\\/]/).pop() ?? '';
  if (!base) return '';
  let decoded = base;
  try {
    decoded = decodeURIComponent(base);
  } catch {
    decoded = base;
  }
  const dot = decoded.lastIndexOf('.');
  if (dot <= 0 || dot === decoded.length - 1) return '';
  const ext = decoded.slice(dot + 1).toLowerCase();
  return /^[a-z0-9]{1,12}$/.test(ext) ? ext : '';
}

/**
 * Human-friendly name: a trimmed hint wins (max 140 chars); otherwise the
 * safely percent-decoded basename of the path; otherwise hostname + path.
 */
export function getDisplayName(raw: string, hint?: string): string {
  const hinted = typeof hint === 'string' ? hint.replace(/\s+/g, ' ').trim() : '';
  if (hinted) return hinted.slice(0, MAX_DISPLAY_NAME);
  if (typeof raw !== 'string') return '';
  const text = raw.trim();
  if (!text) return '';

  let pathname = '';
  let hostname = '';
  let parsed = false;
  try {
    const url = new URL(text);
    pathname = url.pathname;
    hostname = url.hostname;
    parsed = true;
  } catch {
    // Not an absolute URL: treat it like a path, stripping scheme/query/hash.
    let rest = text;
    const scheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/([^/?#]*)/.exec(rest);
    if (scheme) {
      hostname = scheme[1];
      rest = rest.slice(scheme[0].length);
    }
    const hashAt = rest.indexOf('#');
    if (hashAt >= 0) rest = rest.slice(0, hashAt);
    const queryAt = rest.indexOf('?');
    if (queryAt >= 0) rest = rest.slice(0, queryAt);
    pathname = rest;
  }

  // A trailing slash means the path points at a directory, not a file name.
  const directoryLike = pathname.endsWith('/');
  const segments = pathname.split('/').filter((segment) => segment.length > 0);
  const last = !directoryLike && segments.length > 0 ? segments[segments.length - 1] : '';
  if (last) {
    let decoded = last;
    try {
      decoded = decodeURIComponent(last);
    } catch {
      decoded = last;
    }
    // Control characters are never useful in a display name.
    decoded = decoded.replace(/[\u0000-\u001f\u007f]/g, '').trim();
    if (decoded) return decoded.slice(0, MAX_DISPLAY_NAME);
  }

  // Nothing filename-like: fall back to hostname + path snippet.
  const cleanPath = pathname.replace(/\/+$/, '');
  const pathPart = cleanPath.startsWith('/') || !cleanPath ? cleanPath : `/${cleanPath}`;
  if (parsed) {
    return `${hostname}${cleanPath ? pathPart : ''}`.slice(0, MAX_DISPLAY_NAME);
  }
  return `${hostname}${hostname && cleanPath ? pathPart : cleanPath}`.slice(0, MAX_DISPLAY_NAME);
}

/** Lowercased hostname of an absolute URL, or '' when parsing fails. */
export function getHostname(raw: string): string {
  if (typeof raw !== 'string') return '';
  const text = raw.trim();
  if (!text) return '';
  try {
    return new URL(text).hostname;
  } catch {
    return '';
  }
}

/** Human readable byte size such as `1.2 MB`; missing/invalid input gives '—'. */
export function formatBytes(bytes?: number | null): string {
  if (bytes === null || bytes === undefined) return '—';
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return '—';
  const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  let rounded = Math.round(value * 10) / 10;
  // 1023.96 KB rounds to 1024 KB; show 1 MB instead.
  if (rounded >= 1024 && unit < units.length - 1) {
    rounded = Math.round((value / 1024) * 10) / 10;
    unit++;
  }
  const text = Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
  return `${text} ${units[unit]}`;
}

const STREAM_EXTENSIONS: ReadonlySet<string> = new Set(['m3u8', 'mpd', 'm4s']);
const IMAGE_EXTENSIONS: ReadonlySet<string> = new Set([
  'jpg',
  'jpeg',
  'png',
  'gif',
  'webp',
  'svg',
  'ico',
  'bmp',
  'avif',
  'apng',
  'jfif',
  'tif',
  'tiff',
  'heic',
  'heif',
  'cur',
]);
const AUDIO_EXTENSIONS: ReadonlySet<string> = new Set([
  'mp3',
  'wav',
  'ogg',
  'oga',
  'opus',
  'flac',
  'aac',
  'm4a',
  'wma',
  'mid',
  'midi',
  'aiff',
  'aif',
  'amr',
]);
const VIDEO_EXTENSIONS: ReadonlySet<string> = new Set([
  'mp4',
  'webm',
  'ogv',
  'flv',
  'wmv',
  'mkv',
  'avi',
  'mov',
  'mpg',
  'mpeg',
  'm4v',
  '3gp',
  '3g2',
]);
const FONT_EXTENSIONS: ReadonlySet<string> = new Set(['woff2', 'woff', 'ttf', 'otf', 'eot']);
const DOCUMENT_EXTENSIONS: ReadonlySet<string> = new Set([
  'pdf',
  'doc',
  'docx',
  'xls',
  'xlsx',
  'ppt',
  'pptx',
  'txt',
  'rtf',
  'epub',
  'md',
  'odt',
  'ods',
]);
const ARCHIVE_EXTENSIONS: ReadonlySet<string> = new Set([
  'zip',
  'rar',
  '7z',
  'tar',
  'gz',
  'tgz',
  'bz2',
  'xz',
  'apk',
  'exe',
  'msi',
  'dmg',
  'pkg',
  'iso',
  'deb',
  'rpm',
  'appimage',
]);

function normalizeMime(mime?: string): string {
  return typeof mime === 'string' ? mime.split(';')[0].trim().toLowerCase() : '';
}

function isStreamMime(mime: string): boolean {
  return (
    mime === 'application/vnd.apple.mpegurl' ||
    mime === 'application/x-mpegurl' ||
    mime === 'audio/mpegurl' ||
    mime === 'audio/x-mpegurl' ||
    mime === 'application/dash+xml' ||
    mime === 'video/mp2t'
  );
}

function isJsMime(mime: string): boolean {
  return mime.includes('javascript') || mime.includes('ecmascript');
}

function isFontMime(mime: string): boolean {
  return (
    mime.startsWith('font/') ||
    mime.includes('font') ||
    mime === 'application/vnd.ms-opentype' ||
    mime === 'application/x-woff'
  );
}

function isDocumentMime(mime: string): boolean {
  return (
    mime === 'application/pdf' ||
    mime === 'application/x-pdf' ||
    mime === 'application/msword' ||
    mime === 'application/vnd.ms-excel' ||
    mime === 'application/vnd.ms-powerpoint' ||
    mime.includes('officedocument') ||
    mime.includes('opendocument') ||
    mime === 'application/rtf' ||
    mime === 'text/rtf' ||
    mime === 'application/epub+zip' ||
    mime === 'text/plain' ||
    mime === 'text/markdown' ||
    mime === 'text/x-markdown' ||
    mime === 'text/html' ||
    mime === 'application/xhtml+xml'
  );
}

function isArchiveMime(mime: string): boolean {
  return (
    mime === 'application/zip' ||
    mime === 'application/x-zip-compressed' ||
    mime === 'application/x-rar-compressed' ||
    mime === 'application/vnd.rar' ||
    mime === 'application/x-7z-compressed' ||
    mime === 'application/x-tar' ||
    mime === 'application/gzip' ||
    mime === 'application/x-gzip' ||
    mime === 'application/x-bzip2' ||
    mime === 'application/x-xz' ||
    mime === 'application/vnd.android.package-archive' ||
    mime === 'application/x-msdownload' ||
    mime === 'application/x-msi' ||
    mime === 'application/x-ms-installer' ||
    mime === 'application/x-apple-diskimage' ||
    mime === 'application/x-iso9660-image' ||
    mime === 'application/x-deb' ||
    mime === 'application/x-debian-package' ||
    mime === 'application/vnd.debian.binary-package' ||
    mime === 'application/x-rpm' ||
    mime === 'application/x-redhat-package-manager'
  );
}

/**
 * Classify a network request. The rule order mirrors the contract: known
 * stream/image/media/style/script/font/document/archive shapes win over the
 * generic request-type buckets; `media` falls back to video, XHR/WebSocket to
 * api. `.ts` only counts as a stream inside a `media` request.
 */
export function kindFromRequestType(requestType: string, rawUrl: string, mime?: string): ResourceKind {
  const rt = typeof requestType === 'string' ? requestType.toLowerCase() : '';
  const ext = fileExtension(rawUrl);
  const m = normalizeMime(mime);

  if (STREAM_EXTENSIONS.has(ext) || isStreamMime(m)) return 'stream';
  if (rt === 'media' && ext === 'ts') return 'stream';

  if (IMAGE_EXTENSIONS.has(ext) || m.startsWith('image/')) return 'image';
  if (AUDIO_EXTENSIONS.has(ext) || m.startsWith('audio/')) return 'audio';
  if (VIDEO_EXTENSIONS.has(ext) || m.startsWith('video/')) return 'video';

  if (ext === 'css' || m === 'text/css' || rt === 'stylesheet') return 'style';
  if (ext === 'js' || ext === 'mjs' || ext === 'cjs' || isJsMime(m) || rt === 'script') return 'script';
  if (FONT_EXTENSIONS.has(ext) || isFontMime(m) || rt === 'font') return 'font';

  if (
    DOCUMENT_EXTENSIONS.has(ext) ||
    isDocumentMime(m) ||
    rt === 'main_frame' ||
    rt === 'sub_frame' ||
    rt === 'document'
  ) {
    return 'document';
  }

  if (ARCHIVE_EXTENSIONS.has(ext) || isArchiveMime(m)) return 'archive';

  if (rt === 'image') return 'image';
  if (rt === 'media') return 'video';
  if (rt === 'xmlhttprequest' || rt === 'websocket') return 'api';
  return 'other';
}

/** Classify a resource from its URL plus optional MIME / request type / DOM kind. */
export function classifyResource(rawUrl: string, hint?: ClassifyHint): ResourceKind {
  if (hint?.domKind) return hint.domKind;
  return kindFromRequestType(hint?.requestType ?? '', rawUrl, hint?.mime);
}
