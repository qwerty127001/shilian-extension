/**
 * 拾链 · 页面资源扫描器（isolated world，esbuild 打成 IIFE 后按需注入）。
 *
 * 契约：同步返回 FrameScanResult；不发起任何网络请求、不修改页面 DOM。
 * 入口挂载到 globalThis.__SHILIAN_SCAN__，供 background 的 executeScript(func) 调用。
 */
import type {
  FrameScanResult,
  RawDomResource,
  RawNetdiskCandidate,
  ResourceKind,
} from './shared/types';
import { classifyResource, fileExtension, normalizeResourceUrl } from './shared/url';
import { detectNetdisk, extractPassword, makeNetdiskId } from './shared/netdisk';

const MAX_RESOURCES = 1200;
const MAX_NETDISKS = 200;
const MAX_COMPUTED_ELEMENTS = 3500;
const MAX_ROOTS = 200;
const MAX_INLINE_SCRIPT_URLS = 250;
const MAX_TEXT_LENGTH = 2_000_000;
const MAX_LABEL = 140;
const MAX_TITLE = 120;
const MAX_RULE_COUNT = 30_000;
const MAX_JSON_NODES = 4000;

/** Extensions that clearly identify a static resource (inline data / JSON payloads). */
const STATIC_EXTS = new Set<string>([
  'png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'ico', 'bmp', 'avif', 'tif', 'tiff', 'apng', 'jfif',
  'mp4', 'webm', 'mov', 'm4v', 'mkv', 'avi', 'ogv', 'flv', 'wmv',
  'mp3', 'wav', 'ogg', 'oga', 'm4a', 'flac', 'aac', 'opus', 'wma',
  'm3u8', 'mpd', 'm4s', 'ts',
  'css', 'js', 'mjs', 'cjs',
  'woff2', 'woff', 'ttf', 'otf', 'eot',
  'pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'txt', 'rtf', 'epub', 'md', 'odt', 'ods', 'csv', 'vtt', 'srt',
  'zip', 'rar', '7z', 'tar', 'gz', 'tgz', 'bz2', 'xz', 'apk', 'exe', 'msi', 'dmg', 'pkg', 'iso', 'deb', 'rpm', 'appimage',
  'wasm', 'json', 'xml',
]);

/** Extensions accepted inside inline <script> text (stricter: skips .json/.xml/.ts to avoid code noise). */
const INLINE_JS_EXTS = new Set<string>([
  'png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'ico', 'bmp', 'avif', 'apng',
  'mp4', 'webm', 'mov', 'm4v', 'mkv', 'avi', 'ogv',
  'mp3', 'wav', 'ogg', 'm4a', 'flac', 'aac', 'opus',
  'm3u8', 'mpd', 'm4s',
  'css', 'js', 'mjs', 'woff2', 'woff', 'ttf', 'otf', 'eot',
  'pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'epub', 'rtf',
  'zip', 'rar', '7z', 'tar', 'gz', 'tgz', 'apk', 'exe', 'msi', 'dmg', 'pkg', 'iso', 'deb', 'rpm', 'wasm',
]);

/** Extensions that make a plain <a href> a "file link" worth collecting. */
const LINK_RESOURCE_EXTS = new Set<string>([
  'pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'txt', 'rtf', 'epub', 'md', 'odt', 'ods',
  'mp3', 'wav', 'ogg', 'm4a', 'flac', 'aac', 'opus',
  'mp4', 'webm', 'mov', 'm4v', 'mkv', 'avi', 'ogv', 'm3u8', 'mpd', 'm4s',
  'zip', 'rar', '7z', 'tar', 'gz', 'tgz', 'bz2', 'xz', 'apk', 'exe', 'msi', 'dmg', 'pkg', 'iso', 'deb', 'rpm', 'appimage',
  'jpg', 'jpeg', 'png', 'gif', 'webp', 'svg', 'bmp', 'ico', 'avif', 'tif', 'tiff', 'apng',
]);

const LAZY_IMG_ATTRS = [
  'data-src', 'data-original', 'data-lazy-src', 'data-lazy', 'data-echo', 'data-lib-src',
  'data-actualsrc', 'data-original-src', 'data-ks-lazyload',
];
const LAZY_SRCSET_ATTRS = ['data-srcset', 'data-lazy-srcset', 'data-original-srcset'];
const SHARE_DATA_ATTRS = ['data-url', 'data-href', 'data-link', 'data-share-url'];
const COMPUTED_PROPS = ['background-image', 'border-image-source', 'list-style-image', 'mask-image', '-webkit-mask-image', 'cursor', 'content'];

const META_KINDS: Record<string, ResourceKind> = {
  'og:image': 'image',
  'og:image:url': 'image',
  'og:image:secure_url': 'image',
  'og:video': 'video',
  'og:video:url': 'video',
  'og:video:secure_url': 'video',
  'og:audio': 'audio',
  'og:audio:url': 'audio',
  'og:audio:secure_url': 'audio',
  'twitter:image': 'image',
  'twitter:image:src': 'image',
  'twitter:player': 'video',
  'twitter:player:stream': 'stream',
};

const FOUND_BY_RANK: Record<RawNetdiskCandidate['foundBy'], number> = { anchor: 0, attribute: 1, text: 2 };
const XLINK_NS = 'http://www.w3.org/1999/xlink';
type AnyRoot = Document | ShadowRoot | DocumentFragment;

function cleanLabel(value: string | null | undefined, max = MAX_LABEL): string | undefined {
  if (!value) return undefined;
  const text = value.replace(/\s+/g, ' ').trim();
  if (!text) return undefined;
  return text.length > max ? text.slice(0, max) : text;
}

/** HTML srcset tokenizer (data: URLs contain commas, so a naive split breaks). */
function parseSrcset(value: string | null | undefined): string[] {
  if (!value) return [];
  const out: string[] = [];
  const s = value;
  const isWs = (c: string): boolean => c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === '\f';
  let i = 0;
  while (i < s.length) {
    while (i < s.length && (isWs(s[i]) || s[i] === ',')) i++;
    if (i >= s.length) break;
    const start = i;
    while (i < s.length && !isWs(s[i])) i++;
    let url = s.slice(start, i);
    if (/,$/.test(url)) {
      url = url.replace(/,+$/, '');
      if (url) out.push(url);
      continue;
    }
    // skip the descriptor list up to the next top-level comma
    let inParen = false;
    while (i < s.length) {
      const c = s[i];
      if (c === '(') inParen = true;
      else if (c === ')') inParen = false;
      i++;
      if (c === ',' && !inParen) break;
    }
    if (url) out.push(url);
  }
  return out;
}

function classifySafe(rawUrl: string): ResourceKind {
  try {
    return classifyResource(rawUrl);
  } catch {
    return 'other';
  }
}

/** Media element kind: honour stream/audio extensions, fall back to the element's own kind. */
function mediaKind(rawUrl: string, elem: 'video' | 'audio'): ResourceKind {
  const classified = rawUrl ? classifySafe(rawUrl) : 'other';
  if (elem === 'audio') {
    if (classified === 'stream' || classified === 'audio') return classified;
    return 'audio';
  }
  if (classified === 'video' || classified === 'stream' || classified === 'audio') return classified;
  return 'video';
}

/** Extract url(...), @import and image-set("...") references from a CSS text chunk. */
function extractCssUrls(css: string): Array<{ raw: string; isImport: boolean }> {
  const out: Array<{ raw: string; isImport: boolean }> = [];
  if (!css) return out;
  const push = (value: string | undefined, isImport: boolean): void => {
    const raw = (value || '').trim();
    if (!raw || raw.length > 2048) return;
    if (/^(data|blob|about|javascript):/i.test(raw)) return;
    out.push({ raw, isImport });
  };
  let m: RegExpExecArray | null;
  const importUrlRe = /@import\s+url\(\s*(?:"([^"]+)"|'([^']+)'|([^)'"\s]+))\s*\)/gi;
  while ((m = importUrlRe.exec(css))) push(m[1] || m[2] || m[3], true);
  const importStrRe = /@import\s+(?:"([^"]+)"|'([^']+)')/gi;
  while ((m = importStrRe.exec(css))) push(m[1] || m[2], true);
  const urlRe = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)'"\s]+))\s*\)/gi;
  while ((m = urlRe.exec(css))) push(m[1] ?? m[2] ?? m[3], false);
  const setRe = /image-set\(([^()]*(?:\([^()]*\)[^()]*)*)\)/gi;
  while ((m = setRe.exec(css))) {
    const inner = m[1] || '';
    const strRe = /"([^"]+)"|'([^']+)'/g;
    let sm: RegExpExecArray | null;
    while ((sm = strRe.exec(inner))) push(sm[1] || sm[2], false);
  }
  return out;
}

type DetectedNetdisk = Pick<RawNetdiskCandidate, 'url' | 'pwd' | 'provider' | 'providerName' | 'badge' | 'tone'>;

/** Main entry: scan the current frame synchronously. Never throws for scan errors. */
export function scanFrame(): FrameScanResult {
  const scannedAt = Date.now();
  const baseURI = document.baseURI || location.href;
  const resources = new Map<string, RawDomResource>();
  const netdisks = new Map<string, RawNetdiskCandidate>();

  let skippedComputed = 0;
  let inlineScriptUrls = 0;
  let cssRuleCount = 0;

  // ------------------------------------------------------------------ helpers

  const safeDetect = (raw: string, base?: string): DetectedNetdisk | null => {
    try {
      const hit = detectNetdisk(raw, base || baseURI);
      return hit ? (hit as DetectedNetdisk) : null;
    } catch {
      return null;
    }
  };

  const safePwd = (text: string | null | undefined): string => {
    if (!text) return '';
    try {
      return extractPassword(text) || '';
    } catch {
      return '';
    }
  };

  const textOf = (el: Element): string => {
    try {
      const html = el as HTMLElement;
      const inner = typeof html.innerText === 'string' ? html.innerText : '';
      return (inner || el.textContent || '').replace(/\s+/g, ' ').trim();
    } catch {
      return '';
    }
  };

  /** Add a static resource; returns true only when it was newly inserted. */
  const addResource = (
    rawUrl: string | null | undefined,
    kind: ResourceKind,
    source: RawDomResource['source'],
    via: string,
    label?: string,
    base?: string,
  ): boolean => {
    if (!rawUrl) return false;
    const trimmed = rawUrl.trim();
    if (!trimmed) return false;
    if (/^(data|blob|javascript|mailto|tel|about|chrome|edge|file|filesystem):/i.test(trimmed)) return false;
    let url: string | null = null;
    try {
      url = normalizeResourceUrl(trimmed, base || baseURI);
    } catch {
      url = null;
    }
    if (!url) return false;
    const prev = resources.get(url);
    if (prev) {
      if (prev.kind === 'other' && kind !== 'other') prev.kind = kind;
      if (!prev.label && label) prev.label = label;
      return false;
    }
    if (resources.size >= MAX_RESOURCES) return false;
    const item: RawDomResource = { url, kind, source };
    if (via) item.via = via.slice(0, 60);
    if (label) item.label = label;
    resources.set(url, item);
    return true;
  };

  const addNetdisk = (
    nd: DetectedNetdisk,
    foundBy: RawNetdiskCandidate['foundBy'],
    title?: string,
    pwd?: string,
  ): void => {
    if (!nd || typeof nd.url !== 'string' || !nd.url) return;
    let id = '';
    try {
      id = makeNetdiskId(nd.url);
    } catch {
      return;
    }
    if (!id) return;
    const nextPwd = cleanLabel(pwd || nd.pwd || '', 32) || '';
    const nextTitle = cleanLabel(title, MAX_TITLE);
    const prev = netdisks.get(id);
    if (!prev) {
      if (netdisks.size >= MAX_NETDISKS) return;
      const candidate: RawNetdiskCandidate = {
        url: nd.url,
        pwd: nextPwd,
        provider: nd.provider,
        providerName: nd.providerName,
        badge: nd.badge,
        tone: nd.tone,
        foundBy,
      };
      if (nextTitle) candidate.title = nextTitle;
      netdisks.set(id, candidate);
      return;
    }
    const merged: RawNetdiskCandidate = { ...prev };
    if (!merged.pwd && nextPwd) merged.pwd = nextPwd;
    if (nextTitle && nextTitle.length > (merged.title || '').trim().length) merged.title = nextTitle;
    if (FOUND_BY_RANK[foundBy] < FOUND_BY_RANK[merged.foundBy]) merged.foundBy = foundBy;
    netdisks.set(id, merged);
  };

  const parentAcrossShadow = (el: Element): Element | null => {
    if (el.parentElement) return el.parentElement;
    try {
      const root = el.getRootNode();
      if (typeof ShadowRoot !== 'undefined' && root instanceof ShadowRoot) return root.host;
    } catch {
      /* ignore */
    }
    return null;
  };

  /** Nearest li/article/tr/p/div ancestor with text length <= 600 containing a password. */
  const ancestorPassword = (start: Element): string => {
    let cur = parentAcrossShadow(start);
    let steps = 0;
    while (cur && steps < 10) {
      const tag = (cur.localName || '').toLowerCase();
      if (tag === 'li' || tag === 'article' || tag === 'tr' || tag === 'p' || tag === 'div') {
        const text = textOf(cur);
        if (text.length > 600) break;
        if (text) {
          const pwd = safePwd(text);
          if (pwd) return pwd;
        }
      }
      cur = parentAcrossShadow(cur);
      steps++;
    }
    return '';
  };

  // ---------------------------------------------------------------- CSS helpers

  /** `base` is what relative url()/@import values resolve against (stylesheet URL for CSSOM; baseURI for inline). */
  const collectCssText = (css: string, via: string, base?: string): void => {
    if (!css || css.length > 2_000_000) return;
    let items: Array<{ raw: string; isImport: boolean }>;
    try {
      items = extractCssUrls(css);
    } catch {
      return;
    }
    for (const it of items) {
      const kind: ResourceKind = it.isImport ? 'style' : classifySafe(it.raw);
      addResource(it.raw, kind, 'css', via, undefined, base || baseURI);
    }
  };

  const readComputed = (style: CSSStyleDeclaration, via: string): void => {
    for (const prop of COMPUTED_PROPS) {
      let value = '';
      try {
        value = style.getPropertyValue(prop);
      } catch {
        value = '';
      }
      if (!value || value === 'none' || value === 'normal') continue;
      if (value.indexOf('url(') === -1) continue;
      // computed values are normally absolute already; inline/document base is the correct fallback
      collectCssText(value, via, baseURI);
    }
  };

  const seenSheets = new Set<object>();

  /**
   * Walk the rules of one stylesheet.
   * `base` is the URL that relative url()/@import values inside these rules resolve against:
   *  - CSSStyleSheet.href for external (<link>) stylesheets,
   *  - the imported sheet's href for CSSImportRule.styleSheet,
   *  - document.baseURI for inline <style>, adopted or constructed sheets (href === null).
   * Grouping rules (media/supports/layer/scope) and nested style rules stay on the same base.
   */
  const walkRules = (rules: CSSRuleList, depth: number, base: string): void => {
    if (depth > 6) return;
    let len = 0;
    try {
      len = rules.length;
    } catch {
      return;
    }
    for (let i = 0; i < len; i++) {
      if (cssRuleCount >= MAX_RULE_COUNT) return;
      cssRuleCount++;
      let rule: CSSRule | null = null;
      try {
        rule = rules[i] || null;
      } catch {
        rule = null;
      }
      if (!rule) continue;
      try {
        const text = rule.cssText;
        // Both `@import "sub/a.css"` and `background:url(img/a.png)` are relative to the sheet that contains the rule.
        if (text && /url\(|@import|image-set\(/i.test(text)) collectCssText(text, 'CSSOM', base);
      } catch {
        /* ignore unreadable rule */
      }
      let nested: CSSRuleList | null = null;
      let nestedBase = base;
      try {
        const sheet = (rule as unknown as { styleSheet?: CSSStyleSheet | null }).styleSheet;
        if (sheet) {
          if (!seenSheets.has(sheet)) {
            seenSheets.add(sheet);
            try {
              nested = sheet.cssRules || null;
              nestedBase = typeof sheet.href === 'string' && sheet.href ? sheet.href : base;
            } catch {
              nested = null;
            }
          }
        }
      } catch {
        nested = null;
      }
      if (!nested) {
        try {
          nested = (rule as unknown as { cssRules?: CSSRuleList | null }).cssRules || null;
          nestedBase = base;
        } catch {
          nested = null;
        }
      }
      if (nested && nested !== rules) {
        try {
          if (nested.length) walkRules(nested, depth + 1, nestedBase);
        } catch {
          /* ignore */
        }
      }
    }
  };

  const collectSheet = (sheet: CSSStyleSheet | null | undefined): void => {
    if (!sheet || seenSheets.has(sheet)) return;
    seenSheets.add(sheet);
    let rules: CSSRuleList | null = null;
    try {
      rules = sheet.cssRules || null;
    } catch {
      return; // cross-origin / opaque sheet: network layer covers the CSS file itself
    }
    if (!rules) return;
    // sheet.href is the absolute stylesheet URL for linked/imported sheets; null for inline/adopted/constructed sheets.
    const sheetBase = typeof sheet.href === 'string' && sheet.href ? sheet.href : baseURI;
    walkRules(rules, 0, sheetBase);
  };

  const collectRootSheets = (root: AnyRoot): void => {
    if (root instanceof Document || root instanceof ShadowRoot) {
      try {
        const sheets = root.styleSheets;
        for (let i = 0; i < sheets.length; i++) collectSheet(sheets[i]);
      } catch {
        /* ignore */
      }
      try {
        const adopted = root.adoptedStyleSheets;
        if (adopted) for (const s of adopted) collectSheet(s);
      } catch {
        /* ignore */
      }
    }
  };

  // ---------------------------------------------------------- inline data helpers

  const collectInlineScript = (text: string): void => {
    if (!text || inlineScriptUrls >= MAX_INLINE_SCRIPT_URLS) return;
    const tryAdd = (rawValue: string): void => {
      if (inlineScriptUrls >= MAX_INLINE_SCRIPT_URLS) return;
      let candidate = rawValue.trim();
      if (!candidate || candidate.length > 2048) return;
      candidate = candidate.replace(/[),.;]+$/g, '');
      if (!candidate || /\s/.test(candidate)) return;
      if (candidate.includes('\\') || candidate.includes('${')) return;
      const ext = fileExtension(candidate);
      if (!INLINE_JS_EXTS.has(ext)) return;
      let url: string | null = null;
      try {
        url = normalizeResourceUrl(candidate, baseURI);
      } catch {
        url = null;
      }
      if (!url || resources.has(url)) return;
      if (addResource(candidate, classifySafe(candidate), 'script', 'inline')) inlineScriptUrls++;
    };

    try {
      const absRe = /(?:https?:)?\/\/[A-Za-z0-9\-._~:\/?#\[\]@!$&'()*+,;=%]+/gi;
      let m: RegExpExecArray | null;
      while ((m = absRe.exec(text))) {
        if (inlineScriptUrls >= MAX_INLINE_SCRIPT_URLS) return;
        tryAdd(m[0]);
      }
    } catch {
      /* ignore regex failure */
    }

    const quotedPatterns = [/"([^"\r\n]{1,2048})"/g, /'([^'\r\n]{1,2048})'/g, /`([^`\r\n$]{1,2048})`/g];
    for (const re of quotedPatterns) {
      try {
        let m: RegExpExecArray | null;
        while ((m = re.exec(text))) {
          if (inlineScriptUrls >= MAX_INLINE_SCRIPT_URLS) return;
          const s = m[1] || '';
          if (!s || s.includes('\\')) continue;
          // 只接受相对路径（以 / ./ ../ 开头）或中间带 / 的相对资源路径
          if (!(s.startsWith('/') || s.startsWith('./') || s.startsWith('../') || /^[A-Za-z0-9_@~%-]+(?:\/[A-Za-z0-9_@~%.\-]+)+/.test(s))) continue;
          tryAdd(s);
        }
      } catch {
        /* ignore */
      }
    }
  };

  const collectJsonLd = (text: string): void => {
    if (!text || text.length > 1_500_000) return;
    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch {
      return;
    }
    let nodes = 0;
    const walk = (value: unknown, depth: number, hint: ResourceKind | null): void => {
      if (value == null || depth > 12 || nodes > MAX_JSON_NODES) return;
      if (typeof value === 'string') {
        // 只会由数组元素（如 thumbnailUrl: ["/a.svg", "/b.svg"]）或根字符串走到这里
        if (hint) addResource(value, hint === 'other' ? classifySafe(value) : hint, 'script', 'ld+json');
        return;
      }
      if (Array.isArray(value)) {
        for (const item of value) walk(item, depth + 1, hint);
        return;
      }
      if (typeof value !== 'object') return;
      nodes++;
      let entries: Array<[string, unknown]>;
      try {
        entries = Object.entries(value as Record<string, unknown>);
      } catch {
        return;
      }
      for (const [k, v] of entries) {
        const lk = k.toLowerCase();
        if (typeof v === 'string') {
          let kind: ResourceKind | null = null;
          if (lk === 'contenturl') {
            const c = classifySafe(v);
            kind = c === 'other' ? hint || 'other' : c;
          } else if (lk === 'thumbnailurl' || lk === 'thumbnail' || lk === 'logo' || lk === 'image') {
            kind = 'image';
          } else if (lk === 'embedurl') {
            const c = classifySafe(v);
            kind = c === 'other' ? 'video' : c;
          } else if (lk === 'video') {
            kind = mediaKind(v, 'video');
          } else if (lk === 'audio') {
            kind = mediaKind(v, 'audio');
          } else if (lk === 'url' && hint) {
            kind = hint;
          }
          if (kind) addResource(v, kind, 'script', 'ld+json');
          continue;
        }
        if (v && typeof v === 'object') {
          let childHint: ResourceKind | null = hint;
          if (lk === 'image' || lk === 'thumbnail' || lk === 'thumbnailurl' || lk === 'logo' || lk === 'screenshot') childHint = 'image';
          else if (lk === 'video' || lk === 'embedurl') childHint = 'video';
          else if (lk === 'audio') childHint = 'audio';
          else if (lk === 'contenturl') childHint = 'other'; // classify each item individually
          walk(v, depth + 1, childHint);
        }
      }
    };
    walk(data, 0, null);
  };

  const JSON_KEY_RE = /(src|url|image|video|file|poster|cover|thumb|icon|logo|audio|href|download)/i;

  const collectJsonData = (text: string): void => {
    if (!text || text.length > 1_500_000) return;
    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch {
      return;
    }
    let nodes = 0;
    const walk = (value: unknown, depth: number, keyName: string): void => {
      if (value == null || depth > 14 || nodes > MAX_JSON_NODES) return;
      if (typeof value === 'string') {
        const s = value.trim();
        if (!s || s.length > 2048 || /\s/.test(s)) return;
        if (!keyName || !JSON_KEY_RE.test(keyName)) return;
        if (/^(data|blob|javascript|mailto|tel|about|chrome|edge|file):/i.test(s)) return;
        const ext = fileExtension(s);
        if (!STATIC_EXTS.has(ext)) return;
        const looksPath = /^(https?:)?\/\//i.test(s) || s.startsWith('/') || s.startsWith('./') || s.startsWith('../') || /^[A-Za-z0-9_@~%-]+(?:\/[A-Za-z0-9_@~%.\-]+)+/.test(s);
        if (!looksPath) return;
        let kind = classifySafe(s);
        if (kind === 'other') {
          if (/image|thumb|cover|icon|logo|poster|thumb/i.test(keyName)) kind = 'image';
          else if (/video/i.test(keyName)) kind = 'video';
          else if (/audio|music/i.test(keyName)) kind = 'audio';
        }
        addResource(s, kind, 'script', 'json');
        return;
      }
      if (Array.isArray(value)) {
        for (const item of value) walk(item, depth + 1, keyName);
        return;
      }
      if (typeof value === 'object') {
        nodes++;
        let entries: Array<[string, unknown]>;
        try {
          entries = Object.entries(value as Record<string, unknown>);
        } catch {
          return;
        }
        for (const [k, v] of entries) walk(v, depth + 1, k);
      }
    };
    walk(data, 0, '');
  };

  // ------------------------------------------------------------- netdisk helpers

  const handleAnchor = (a: Element): void => {
    const hrefAttr = a.getAttribute('href');
    if (!hrefAttr) return;
    const href = hrefAttr.trim();
    if (!href || href.startsWith('#')) return;
    if (/^(javascript|mailto|tel|data|blob|about|sms|weixin|whatsapp):/i.test(href)) return;

    const nd = safeDetect(href);
    if (nd) {
      const linkText = textOf(a);
      const titleAttr = a.getAttribute('title');
      const aria = a.getAttribute('aria-label');
      const title = cleanLabel(linkText || titleAttr || aria, MAX_TITLE);
      let pwd = nd.pwd || safePwd(href);
      if (!pwd) pwd = safePwd(linkText.slice(0, 300)) || safePwd(titleAttr) || safePwd(aria);
      if (!pwd) pwd = ancestorPassword(a);
      addNetdisk(nd, 'anchor', title, pwd);
      return;
    }

    let url: string | null = null;
    try {
      url = normalizeResourceUrl(href, baseURI);
    } catch {
      url = null;
    }
    if (!url || !/^https?:/i.test(url)) return;

    const hasDownload = a.hasAttribute('download');
    if (!hasDownload) {
      const ext = fileExtension(url);
      if (!LINK_RESOURCE_EXTS.has(ext)) return;
    }
    const label = cleanLabel(a.getAttribute('download') || a.getAttribute('title') || textOf(a), MAX_LABEL);
    addResource(href, classifySafe(url), 'link', hasDownload ? 'download' : 'a', label);
  };

  const handleDataAttributes = (el: Element): void => {
    for (const attr of SHARE_DATA_ATTRS) {
      const rawValue = el.getAttribute(attr);
      if (!rawValue) continue;
      const trimmed = rawValue.trim();
      if (!trimmed) continue;
      let nd = safeDetect(trimmed);
      if (!nd && /\s/.test(trimmed)) {
        const first = trimmed.split(/\s+/)[0];
        if (first) nd = safeDetect(first);
      }
      if (!nd) continue;
      const text = textOf(el);
      const titleAttr = el.getAttribute('title');
      const aria = el.getAttribute('aria-label');
      let pwd = nd.pwd || safePwd(trimmed);
      if (!pwd) pwd = safePwd(text.slice(0, 300)) || safePwd(titleAttr) || safePwd(aria);
      if (!pwd) pwd = ancestorPassword(el);
      const title = cleanLabel(text || titleAttr || aria, MAX_TITLE);
      addNetdisk(nd, 'attribute', title, pwd);
    }
  };

  // ----------------------------------------------------------------- noscript

  const collectNoscript = (ns: Element): void => {
    let html = '';
    try {
      html = ns.innerHTML || ns.textContent || '';
    } catch {
      html = '';
    }
    if (!html.trim() || html.length > 1_000_000) return;
    let doc: Document;
    try {
      doc = new DOMParser().parseFromString(html, 'text/html');
    } catch {
      return;
    }
    let nodes: Element[];
    try {
      nodes = Array.from(doc.querySelectorAll('img, source, video, audio, a[href]'));
    } catch {
      return;
    }
    for (const node of nodes) {
      try {
        const tag = (node.localName || '').toLowerCase();
        if (tag === 'img') {
          const alt = cleanLabel(node.getAttribute('alt') || node.getAttribute('title'));
          addResource(node.getAttribute('src'), 'image', 'dom', 'noscript', alt);
          for (const s of parseSrcset(node.getAttribute('srcset'))) addResource(s, 'image', 'dom', 'noscript', alt);
          for (const attr of LAZY_IMG_ATTRS) addResource(node.getAttribute(attr), 'image', 'dom', 'noscript', alt);
          for (const attr of LAZY_SRCSET_ATTRS) {
            for (const s of parseSrcset(node.getAttribute(attr))) addResource(s, 'image', 'dom', 'noscript', alt);
          }
        } else if (tag === 'source') {
          const parentTag = node.parentElement ? (node.parentElement.localName || '').toLowerCase() : '';
          const isPicture = parentTag === 'picture';
          const isAudio = parentTag === 'audio';
          const sources: string[] = [];
          const src = node.getAttribute('src');
          if (src) sources.push(src);
          for (const s of parseSrcset(node.getAttribute('srcset'))) sources.push(s);
          for (const s of parseSrcset(node.getAttribute('data-srcset'))) sources.push(s);
          for (const s of sources) {
            const kind: ResourceKind = isPicture ? 'image' : mediaKind(s, isAudio ? 'audio' : 'video');
            addResource(s, kind, 'dom', 'noscript');
          }
        } else if (tag === 'video') {
          const src = node.getAttribute('src');
          if (src) addResource(src, mediaKind(src, 'video'), 'dom', 'noscript');
          const poster = node.getAttribute('poster');
          if (poster) addResource(poster, 'image', 'dom', 'noscript');
        } else if (tag === 'audio') {
          const src = node.getAttribute('src');
          if (src) addResource(src, mediaKind(src, 'audio'), 'dom', 'noscript');
        } else if (tag === 'a') {
          const href = (node.getAttribute('href') || '').trim();
          if (!href || href.startsWith('#')) continue;
          if (safeDetect(href)) continue; // share links belong to netdisks only
          const hasDownload = node.hasAttribute('download');
          if (!hasDownload) continue;
          let url: string | null = null;
          try {
            url = normalizeResourceUrl(href, baseURI);
          } catch {
            url = null;
          }
          if (!url || !/^https?:/i.test(url)) continue;
          const label = cleanLabel(node.getAttribute('download') || node.getAttribute('title') || '', MAX_LABEL);
          addResource(href, classifySafe(url), 'link', 'noscript', label);
        }
      } catch {
        /* ignore single noscript node */
      }
    }
  };

  // ------------------------------------------------------------------ main pass

  const roots: AnyRoot[] = [];
  const seenRoots = new Set<object>();
  const enqueueRoot = (root: AnyRoot | null | undefined): void => {
    if (!root) return;
    if (seenRoots.has(root as object)) return;
    if (roots.length >= MAX_ROOTS) return;
    seenRoots.add(root as object);
    roots.push(root);
  };
  enqueueRoot(document);

  const noscriptEls: Element[] = [];
  let computedVisited = 0;

  try {
    for (let ri = 0; ri < roots.length; ri++) {
      const root = roots[ri];
      collectRootSheets(root);

      let elements: Element[];
      try {
        elements = Array.from(root.querySelectorAll('*'));
      } catch {
        continue;
      }

      for (const el of elements) {
        const tag = (el.localName || el.tagName || '').toLowerCase();
        try {
          if (el.shadowRoot) enqueueRoot(el.shadowRoot);
          if (tag === 'template') {
            const tpl = el as HTMLTemplateElement;
            if (tpl.content) enqueueRoot(tpl.content);
          }
        } catch {
          /* ignore shadow/template discovery error */
        }

        try {
          if (tag === 'img') {
            const img = el as HTMLImageElement;
            const label = cleanLabel(img.getAttribute('alt') || img.getAttribute('title'));
            if (img.currentSrc) addResource(img.currentSrc, 'image', 'dom', 'img', label);
            addResource(img.getAttribute('src'), 'image', 'dom', 'img', label);
            for (const s of parseSrcset(img.getAttribute('srcset'))) addResource(s, 'image', 'dom', 'img', label);
            for (const attr of LAZY_IMG_ATTRS) addResource(img.getAttribute(attr), 'image', 'dom', 'img', label);
            for (const attr of LAZY_SRCSET_ATTRS) {
              for (const s of parseSrcset(img.getAttribute(attr))) addResource(s, 'image', 'dom', 'img', label);
            }
          } else if (tag === 'source') {
            const parentTag = el.parentElement ? (el.parentElement.localName || '').toLowerCase() : '';
            const isPicture = parentTag === 'picture';
            const isAudio = parentTag === 'audio';
            const sources: string[] = [];
            const src = el.getAttribute('src');
            if (src) sources.push(src);
            for (const s of parseSrcset(el.getAttribute('srcset'))) sources.push(s);
            for (const s of parseSrcset(el.getAttribute('data-srcset'))) sources.push(s);
            for (const attr of LAZY_IMG_ATTRS) {
              const v = el.getAttribute(attr);
              if (v) sources.push(v);
            }
            for (const s of sources) {
              const kind: ResourceKind = isPicture ? 'image' : mediaKind(s, isAudio ? 'audio' : 'video');
              addResource(s, kind, 'dom', 'source');
            }
          } else if (tag === 'video') {
            const media = el as HTMLVideoElement;
            if (media.currentSrc) addResource(media.currentSrc, mediaKind(media.currentSrc, 'video'), 'dom', 'video');
            const src = media.getAttribute('src');
            if (src) addResource(src, mediaKind(src, 'video'), 'dom', 'video');
            const poster = media.getAttribute('poster');
            if (poster) addResource(poster, 'image', 'dom', 'poster', cleanLabel(media.getAttribute('title') || media.getAttribute('aria-label')));
          } else if (tag === 'audio') {
            const media = el as HTMLAudioElement;
            if (media.currentSrc) addResource(media.currentSrc, mediaKind(media.currentSrc, 'audio'), 'dom', 'audio');
            const src = media.getAttribute('src');
            if (src) addResource(src, mediaKind(src, 'audio'), 'dom', 'audio');
          } else if (tag === 'track') {
            const src = el.getAttribute('src');
            if (src) addResource(src, 'document', 'dom', 'track', cleanLabel(el.getAttribute('label') || el.getAttribute('srclang')));
          } else if (tag === 'script') {
            const src = el.getAttribute('src');
            if (src) {
              addResource(src, 'script', 'dom', 'script');
            } else {
              const type = (el.getAttribute('type') || '').trim().toLowerCase().split(';')[0].trim();
              const text = el.textContent || '';
              if (text) {
                if (type === 'application/ld+json') collectJsonLd(text);
                else if (type === 'application/json') collectJsonData(text);
                else if (!type || type === 'module' || /(java|ecma)script/.test(type)) collectInlineScript(text);
              }
            }
          } else if (tag === 'link') {
            const href = el.getAttribute('href');
            if (href) {
              const rel = (el.getAttribute('rel') || '').toLowerCase().split(/\s+/).filter(Boolean);
              const has = (token: string): boolean => rel.indexOf(token) !== -1;
              const asAttr = (el.getAttribute('as') || '').toLowerCase();
              const typeAttr = (el.getAttribute('type') || '').toLowerCase();
              if (has('stylesheet')) {
                addResource(href, 'style', 'dom', 'link');
              } else if (has('icon') || has('apple-touch-icon') || has('apple-touch-icon-precomposed') || has('mask-icon')) {
                addResource(href, 'image', 'dom', 'link');
              } else if (has('manifest')) {
                addResource(href, 'document', 'dom', 'link');
              } else if (has('modulepreload')) {
                addResource(href, 'script', 'dom', 'link');
              } else if (has('preload')) {
                let kind: ResourceKind | null = null;
                if (asAttr === 'image') kind = 'image';
                else if (asAttr === 'video') kind = 'video';
                else if (asAttr === 'audio') kind = 'audio';
                else if (asAttr === 'style') kind = 'style';
                else if (asAttr === 'script') kind = 'script';
                else if (asAttr === 'font') kind = 'font';
                else if (asAttr === 'document' || asAttr === 'track') kind = 'document';
                else if (asAttr === 'fetch') {
                  const c = classifySafe(href);
                  kind = c === 'other' ? 'api' : c;
                }
                if (kind) addResource(href, kind, 'dom', 'link');
              } else if (has('dns-prefetch')) {
                // DNS hints carry no fetchable URL
              } else if (has('prefetch')) {
                addResource(href, classifySafe(href), 'dom', 'link');
              } else if (
                has('alternate') &&
                (typeAttr.indexOf('rss') !== -1 || typeAttr.indexOf('atom') !== -1 || typeAttr.indexOf('feed') !== -1 || /(^|\/)(rss|atom|feed)/i.test(href))
              ) {
                addResource(href, 'document', 'dom', 'link');
              }
            }
          } else if (tag === 'iframe' || tag === 'frame') {
            const src = el.getAttribute('src') || el.getAttribute('data-src');
            if (src) addResource(src, 'document', 'dom', tag);
          } else if (tag === 'embed') {
            const src = el.getAttribute('src');
            if (src) addResource(src, classifySafe(src), 'dom', 'embed');
          } else if (tag === 'object') {
            const dataAttr = el.getAttribute('data');
            if (dataAttr) addResource(dataAttr, classifySafe(dataAttr), 'dom', 'object');
          } else if (tag === 'input') {
            const type = (el.getAttribute('type') || '').toLowerCase();
            if (type === 'image') {
              const src = el.getAttribute('src');
              if (src) addResource(src, 'image', 'dom', 'input');
            }
          } else if (tag === 'meta') {
            const key = (el.getAttribute('property') || el.getAttribute('name') || el.getAttribute('itemprop') || '').toLowerCase();
            const kind = META_KINDS[key];
            if (kind) {
              const content = el.getAttribute('content');
              if (content) {
                const finalKind: ResourceKind = kind === 'video' || kind === 'audio' ? mediaKind(content, kind) : kind;
                addResource(content, finalKind, 'dom', 'meta');
              }
            }
          } else if (tag === 'image' || tag === 'use' || tag === 'feimage') {
            const href = el.getAttribute('href') || el.getAttributeNS(XLINK_NS, 'href') || el.getAttribute('xlink:href');
            if (href && !href.trim().startsWith('#') && !/^data:/i.test(href.trim())) {
              addResource(href, 'image', 'dom', 'svg');
            }
          } else if (tag === 'style') {
            const css = el.textContent || '';
            if (css) collectCssText(css, 'style');
          } else if (tag === 'noscript') {
            noscriptEls.push(el);
          } else if (tag === 'a') {
            handleAnchor(el);
          }
        } catch {
          /* ignore single element */
        }

        // data-* share attributes on every element (also covers anchors)
        try {
          handleDataAttributes(el);
        } catch {
          /* ignore */
        }

        // inline style="" attribute (not subject to the computed-style budget)
        try {
          const styleAttr = el.getAttribute('style');
          if (styleAttr) collectCssText(styleAttr, 'style');
        } catch {
          /* ignore */
        }

        // computed styles with element budget
        if (computedVisited < MAX_COMPUTED_ELEMENTS) {
          computedVisited++;
          try {
            const cs = getComputedStyle(el);
            readComputed(cs, 'computed');
            for (const pseudo of ['::before', '::after']) {
              try {
                const ps = getComputedStyle(el, pseudo);
                const contentVal = ps.getPropertyValue('content');
                if (contentVal && contentVal !== 'none' && contentVal !== 'normal') readComputed(ps, 'computed');
              } catch {
                /* ignore pseudo */
              }
            }
          } catch {
            /* ignore computed style */
          }
        } else {
          skippedComputed++;
        }
      }
    }
  } catch {
    /* keep partial results */
  }

  // ------------------------------------------------------------------ noscript
  for (const ns of noscriptEls) {
    try {
      collectNoscript(ns);
    } catch {
      /* ignore */
    }
  }

  // ------------------------------------------------------- plain-text URLs
  try {
    let bodyText = '';
    try {
      const body = document.body as HTMLElement | null;
      bodyText = body && typeof body.innerText === 'string' ? body.innerText : document.body ? document.body.textContent || '' : '';
    } catch {
      bodyText = '';
    }
    if (bodyText.length > MAX_TEXT_LENGTH) bodyText = bodyText.slice(0, MAX_TEXT_LENGTH);
    if (bodyText) {
      const re = /https?:\/\/[A-Za-z0-9\-._~:\/?#\[\]@!$&'()*+,;=%]+/g;
      let m: RegExpExecArray | null;
      while ((m = re.exec(bodyText))) {
        if (netdisks.size >= MAX_NETDISKS) break;
        const raw = m[0].replace(/[.,;:!?'"`)\]}]+$/g, '');
        if (!raw || raw.length < 10) continue;
        const nd = safeDetect(raw);
        if (!nd) continue;
        let id = '';
        try {
          id = makeNetdiskId(nd.url);
        } catch {
          continue;
        }
        if (!id) continue;
        // 提取码归属：先看 URL 之后最近的一段文本（常见写法「链接：URL 提取码：xxxx」），
        // 不要把上一个链接的提取码误当成本链接的；仅当 URL 之前完全不含其它 URL 时才回退到前置文本（从近到远按行找）。
        let pwd = nd.pwd || '';
        if (!pwd) {
          const afterRaw = bodyText.slice(m.index + m[0].length, Math.min(bodyText.length, m.index + m[0].length + 140));
          const nextUrlIdx = afterRaw.search(/https?:\/\//);
          const afterText = nextUrlIdx === -1 ? afterRaw : afterRaw.slice(0, nextUrlIdx);
          pwd = safePwd(afterText);
        }
        if (!pwd) {
          const beforeText = bodyText.slice(Math.max(0, m.index - 140), m.index);
          if (beforeText && beforeText.indexOf('://') === -1) {
            const beforeLines = beforeText.split(/\n+/);
            for (let li = beforeLines.length - 1; li >= 0; li--) {
              const p = safePwd(beforeLines[li]);
              if (p) {
                pwd = p;
                break;
              }
            }
          }
        }
        const prev = netdisks.get(id);
        if (prev) {
          // already found via anchor/attribute: only fill missing pwd
          if (!prev.pwd && pwd) netdisks.set(id, { ...prev, pwd });
          continue;
        }
        addNetdisk(nd, 'text', undefined, pwd);
      }
    }
  } catch {
    /* ignore text scan errors */
  }

  const result: FrameScanResult = {
    pageUrl: location.href,
    title: document.title || '',
    scannedAt,
    resources: Array.from(resources.values()).slice(0, MAX_RESOURCES),
    netdisks: Array.from(netdisks.values()).slice(0, MAX_NETDISKS),
  };
  if (skippedComputed > 0) result.skippedComputed = skippedComputed;
  return result;
}

// Entry point consumed by chrome.scripting.executeScript({ func }).
(globalThis as unknown as { __SHILIAN_SCAN__?: () => FrameScanResult }).__SHILIAN_SCAN__ = scanFrame;
