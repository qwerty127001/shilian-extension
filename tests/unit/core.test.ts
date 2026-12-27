import { describe, expect, it } from 'vitest';
import {
  classifyResource,
  fileExtension,
  formatBytes,
  getDisplayName,
  getHostname,
  hashString,
  isDirectHttpUrl,
  isScannableUrl,
  kindFromRequestType,
  normalizePageUrl,
  normalizeResourceUrl,
} from '../../src/shared/url';
import {
  detectNetdisk,
  extractPassword,
  makeNetdiskId,
  makeParseKey,
} from '../../src/shared/netdisk';
import {
  buildFileDownInfoUrl,
  buildFolderListUrl,
  buildParserJsonUrl,
  buildParserTestUrl,
  extractFolderFileEndpoint,
  hintForError,
  isRecordExpired,
  normalizeParserOrigin,
  parseFileDownInfoJson,
  parseFolderListJson,
  parseParserJson,
  parseStatisticsJson,
  resolveParserOrigin,
} from '../../src/shared/parser';
import { PUBLIC_PARSER_ORIGIN } from '../../src/shared/constants';

/* ------------------------------------------------------------------ */
/* url.ts                                                              */
/* ------------------------------------------------------------------ */

describe('hashString', () => {
  it('returns a deterministic 16-char lowercase hex digest', () => {
    const a = hashString('https://example.com/a');
    const b = hashString('https://example.com/a');
    const c = hashString('https://example.com/b');
    expect(a).toMatch(/^[0-9a-f]{16}$/);
    expect(a).toBe(b);
    expect(a).not.toBe(c);
    expect(hashString('')).toMatch(/^[0-9a-f]{16}$/);
    expect(hashString('')).not.toBe(a);
  });
});

describe('normalizeResourceUrl / normalizePageUrl', () => {
  it('keeps http/https/ws/wss, resolves relative URLs and drops hashes', () => {
    expect(normalizeResourceUrl('https://cdn.example.com/a.png?x=1#frag')).toBe(
      'https://cdn.example.com/a.png?x=1',
    );
    expect(normalizeResourceUrl('/assets/a.svg#icon', 'https://site.example/dir/page')).toBe(
      'https://site.example/assets/a.svg',
    );
    expect(normalizeResourceUrl('../img/a.png', 'https://site.example/dir/page')).toBe(
      'https://site.example/img/a.png',
    );
    expect(normalizeResourceUrl('//cdn.example.com/a.js', 'https://site.example')).toBe(
      'https://cdn.example.com/a.js',
    );
    expect(normalizeResourceUrl('ws://example.com/socket#x')).toBe('ws://example.com/socket');
    expect(normalizeResourceUrl('wss://example.com/socket')).toBe('wss://example.com/socket');
    expect(normalizeResourceUrl('HTTPS://EXAMPLE.COM/A#b')).toBe('https://example.com/A');
  });

  it('rejects non-network schemes, malformed input and bare relative URLs', () => {
    for (const raw of [
      'data:image/png;base64,AAAA',
      'blob:https://example.com/uuid',
      'javascript:alert(1)',
      'about:blank',
      'mailto:a@b.com',
      'ftp://example.com/a',
      '/relative/without/base',
      '',
      '   ',
    ]) {
      expect(normalizeResourceUrl(raw)).toBeNull();
    }
    expect(normalizeResourceUrl('not a url')).toBeNull();
  });

  it('normalizes page URLs without fragments and rejects non-http(s)', () => {
    expect(normalizePageUrl('https://Example.com/path?x=1#frag')).toBe(
      'https://example.com/path?x=1',
    );
    expect(normalizePageUrl('http://example.com')).toBe('http://example.com/');
    expect(normalizePageUrl('https://example.com/#/route')).toBe('https://example.com/');
    expect(normalizePageUrl('ftp://example.com/x')).toBe('');
    expect(normalizePageUrl('javascript:alert(1)')).toBe('');
    expect(normalizePageUrl('not a url')).toBe('');
    expect(normalizePageUrl('')).toBe('');
  });

  it('isScannableUrl / isDirectHttpUrl only accept absolute http(s) URLs', () => {
    expect(isScannableUrl('https://example.com/a')).toBe(true);
    expect(isScannableUrl('http://example.com/a')).toBe(true);
    expect(isScannableUrl('Https://example.com/a')).toBe(true);
    expect(isScannableUrl('ws://example.com/a')).toBe(false);
    expect(isScannableUrl('ftp://example.com/a')).toBe(false);
    expect(isScannableUrl('chrome://extensions')).toBe(false);
    expect(isScannableUrl('example.com/a')).toBe(false);
    expect(isScannableUrl('')).toBe(false);
    expect(isScannableUrl(null)).toBe(false);
    expect(isScannableUrl(undefined)).toBe(false);
    expect(isDirectHttpUrl('https://example.com/a?b=1#c')).toBe(true);
    expect(isDirectHttpUrl('//example.com/a')).toBe(false);
    expect(isDirectHttpUrl('blob:https://example.com/x')).toBe(false);
    expect(isDirectHttpUrl(null)).toBe(false);
  });
});

describe('fileExtension', () => {
  it('extracts lowercase extensions without query/hash', () => {
    expect(fileExtension('https://cdn.example.com/img/hero.SVG?x=1#f')).toBe('svg');
    expect(fileExtension('/assets/video.m3u8?token=abc')).toBe('m3u8');
    expect(fileExtension('https://cdn.example.com/file.tar.gz')).toBe('gz');
    expect(fileExtension('https://cdn.example.com/a%2Epng')).toBe('png');
    expect(fileExtension('movie.MP4#t=10')).toBe('mp4');
  });

  it('returns empty for missing or ambiguous extensions', () => {
    expect(fileExtension('https://cdn.example.com/path/file')).toBe('');
    expect(fileExtension('https://cdn.example.com/path/')).toBe('');
    expect(fileExtension('https://cdn.example.com/.hidden')).toBe('');
    expect(fileExtension('https://cdn.example.com/file.')).toBe('');
    expect(fileExtension('')).toBe('');
    expect(fileExtension('?x=1')).toBe('');
  });
});

describe('getDisplayName / getHostname', () => {
  it('prefers a cleaned, length-limited hint', () => {
    expect(getDisplayName('https://cdn.example.com/a/b.png', '  品牌   主视觉  ')).toBe(
      '品牌 主视觉',
    );
    const longHint = getDisplayName('https://cdn.example.com/a.png', 'x'.repeat(200));
    expect(longHint).toHaveLength(140);
    expect(getDisplayName('https://cdn.example.com/a/b.png', '   ')).toBe('b.png');
  });

  it('safely decodes the basename and never throws on malformed encoding', () => {
    expect(
      getDisplayName('https://cdn.example.com/files/%E5%93%81%E7%89%8C%E6%89%8B%E5%86%8C.pdf?dl=1#p=1'),
    ).toBe('品牌手册.pdf');
    expect(() =>
      getDisplayName('https://cdn.example.com/files/%E0%A4%A.png?x=1'),
    ).not.toThrow();
    expect(getDisplayName('https://cdn.example.com/files/%E0%A4%A.png?x=1')).toBe(
      '%E0%A4%A.png',
    );
    expect(getDisplayName('https://cdn.example.com/a/report.pdf?token=abc')).toBe('report.pdf');
    expect(getDisplayName('assets/img/hero.png')).toBe('hero.png');
    expect(getDisplayName('https://cdn.example.com/assets/logo')).toBe('logo');
  });

  it('falls back to hostname + path and limits length', () => {
    expect(getDisplayName('https://example.com/')).toBe('example.com');
    expect(getDisplayName('https://example.com')).toBe('example.com');
    expect(getDisplayName('https://example.com/docs/guide/')).toBe('example.com/docs/guide');
    expect(getDisplayName('')).toBe('');
    expect(getDisplayName('https://cdn.example.com/' + 'a'.repeat(200))).toHaveLength(140);
  });

  it('extracts hostnames', () => {
    expect(getHostname('https://CDN.Example.com:8443/a')).toBe('cdn.example.com');
    expect(getHostname('not a url')).toBe('');
    expect(getHostname('/relative')).toBe('');
    expect(getHostname('')).toBe('');
  });
});

describe('formatBytes', () => {
  it('formats byte sizes with binary units', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(1023)).toBe('1023 B');
    expect(formatBytes(1024)).toBe('1 KB');
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatBytes(1048576)).toBe('1 MB');
    expect(formatBytes(1258291)).toBe('1.2 MB');
    expect(formatBytes(1073741824)).toBe('1 GB');
    expect(formatBytes(1024 ** 4)).toBe('1 TB');
    expect(formatBytes(1048575)).toBe('1 MB');
  });

  it('returns a dash for missing or invalid sizes', () => {
    expect(formatBytes()).toBe('—');
    expect(formatBytes(null)).toBe('—');
    expect(formatBytes(undefined)).toBe('—');
    expect(formatBytes(Number.NaN)).toBe('—');
    expect(formatBytes(Number.POSITIVE_INFINITY)).toBe('—');
    expect(formatBytes(-1)).toBe('—');
  });
});

describe('classifyResource / kindFromRequestType', () => {
  it('explicit DOM kind wins over everything else', () => {
    expect(
      classifyResource('https://x.example/a.png', {
        domKind: 'other',
        mime: 'image/png',
        requestType: 'image',
      }),
    ).toBe('other');
    expect(classifyResource('https://x.example/blob', { domKind: 'script' })).toBe('script');
  });

  it('detects streams: m3u8/mpd/m4s, stream MIME, and .ts only under media', () => {
    expect(kindFromRequestType('', 'https://x.example/v/index.m3u8?token=1')).toBe('stream');
    expect(kindFromRequestType('', 'https://x.example/v/manifest.MPD')).toBe('stream');
    expect(kindFromRequestType('', 'https://x.example/v/chunk.m4s')).toBe('stream');
    expect(kindFromRequestType('xmlhttprequest', 'https://x.example/v/index.m3u8')).toBe('stream');
    expect(kindFromRequestType('', 'https://x.example/v/chunk.ts')).toBe('other');
    expect(kindFromRequestType('media', 'https://x.example/v/chunk.ts?x=1')).toBe('stream');
    expect(kindFromRequestType('media', 'https://x.example/v/blob', 'application/vnd.apple.mpegurl')).toBe(
      'stream',
    );
  });

  it('classifies images, audio and video by extension, MIME or request type', () => {
    expect(kindFromRequestType('', 'https://x.example/a.JPG?w=1')).toBe('image');
    expect(kindFromRequestType('', 'https://x.example/avatar', 'image/webp; charset=binary')).toBe(
      'image',
    );
    expect(kindFromRequestType('image', 'https://x.example/avatar')).toBe('image');
    expect(kindFromRequestType('', 'https://x.example/song.flac')).toBe('audio');
    expect(classifyResource('https://x.example/stream', { mime: 'audio/mpeg' })).toBe('audio');
    expect(kindFromRequestType('', 'https://x.example/movie.MP4#t=1')).toBe('video');
    expect(kindFromRequestType('', 'https://x.example/stream', 'video/webm')).toBe('video');
    expect(kindFromRequestType('media', 'https://x.example/song.mp3')).toBe('audio');
    expect(kindFromRequestType('media', 'https://x.example/stream?token=1')).toBe('video');
  });

  it('classifies styles, scripts and fonts', () => {
    expect(kindFromRequestType('', 'https://x.example/a.css?v=2')).toBe('style');
    expect(kindFromRequestType('', 'https://x.example/style', 'text/css; charset=utf-8')).toBe(
      'style',
    );
    expect(kindFromRequestType('stylesheet', 'https://x.example/style.php')).toBe('style');
    expect(kindFromRequestType('', 'https://x.example/app.mjs')).toBe('script');
    expect(kindFromRequestType('', 'https://x.example/app.cjs')).toBe('script');
    expect(
      kindFromRequestType('', 'https://x.example/app', 'application/javascript; charset=utf-8'),
    ).toBe('script');
    expect(kindFromRequestType('script', 'https://x.example/load.php')).toBe('script');
    expect(kindFromRequestType('', 'https://x.example/f.woff2')).toBe('font');
    expect(kindFromRequestType('', 'https://x.example/f', 'font/woff2')).toBe('font');
    expect(kindFromRequestType('', 'https://x.example/f', 'application/font-woff')).toBe('font');
    expect(kindFromRequestType('font', 'https://x.example/f')).toBe('font');
  });

  it('classifies documents and archives', () => {
    expect(kindFromRequestType('', 'https://x.example/doc.pdf')).toBe('document');
    expect(kindFromRequestType('', 'https://x.example/doc', 'application/pdf')).toBe('document');
    expect(kindFromRequestType('', 'https://x.example/readme', 'text/plain; charset=utf-8')).toBe(
      'document',
    );
    expect(kindFromRequestType('main_frame', 'https://x.example/page.html')).toBe('document');
    expect(kindFromRequestType('sub_frame', 'https://x.example/frame')).toBe('document');
    expect(kindFromRequestType('document', 'https://x.example/download?id=1')).toBe('document');
    expect(kindFromRequestType('', 'https://x.example/book.epub')).toBe('document');
    expect(kindFromRequestType('', 'https://x.example/sheet.xlsx')).toBe('document');
    expect(kindFromRequestType('', 'https://x.example/pkg.7z')).toBe('archive');
    expect(kindFromRequestType('', 'https://x.example/app.apk')).toBe('archive');
    expect(kindFromRequestType('', 'https://x.example/setup.exe')).toBe('archive');
    expect(kindFromRequestType('', 'https://x.example/img.tar.gz')).toBe('archive');
    expect(kindFromRequestType('', 'https://x.example/disk.iso')).toBe('archive');
  });

  it('falls back to api for XHR/WebSocket and other for the rest', () => {
    expect(kindFromRequestType('xmlhttprequest', 'https://x.example/api/items')).toBe('api');
    expect(kindFromRequestType('websocket', 'wss://x.example/socket')).toBe('api');
    expect(kindFromRequestType('xmlhttprequest', 'https://x.example/files/a.zip')).toBe('archive');
    expect(kindFromRequestType('', 'https://x.example/misc')).toBe('other');
    expect(kindFromRequestType('ping', 'https://x.example/ping')).toBe('other');
    expect(classifyResource('https://x.example/api/items', { requestType: 'xmlhttprequest' })).toBe(
      'api',
    );
  });
});

/* ------------------------------------------------------------------ */
/* netdisk.ts                                                          */
/* ------------------------------------------------------------------ */

const TONES = ['amber', 'sky', 'violet', 'rose', 'teal', 'green', 'slate', 'orange'];

describe('detectNetdisk · main providers', () => {
  it('detects quark, moves pwd out of the query and keeps other params', () => {
    const nd = detectNetdisk('https://pan.quark.cn/s/abc123def456?pwd=Qk88&entry=home');
    expect(nd).not.toBeNull();
    expect(nd!.provider).toBe('quark');
    expect(nd!.providerName).toBe('夸克网盘');
    expect(nd!.pwd).toBe('Qk88');
    expect(nd!.url).toBe('https://pan.quark.cn/s/abc123def456?entry=home');
    expect(Object.keys(nd!).sort()).toEqual([
      'badge',
      'provider',
      'providerName',
      'pwd',
      'tone',
      'url',
    ]);
    expect(nd!.badge.length).toBeGreaterThanOrEqual(1);
    expect(nd!.badge.length).toBeLessThanOrEqual(4);
    expect(TONES).toContain(nd!.tone);
    // Relative URL resolved against base.
    const rel = detectNetdisk('/s/abc', 'https://pan.quark.cn');
    expect(rel?.provider).toBe('quark');
    expect(rel?.url).toBe('https://pan.quark.cn/s/abc');
    // Not a share / not a netdisk.
    expect(detectNetdisk('https://pan.quark.cn/')).toBeNull();
    expect(detectNetdisk('https://pan.quark.cn/list#/all')).toBeNull();
    expect(detectNetdisk('https://example.com/s/abc?pwd=1234')).toBeNull();
    expect(detectNetdisk('ftp://pan.quark.cn/s/abc')).toBeNull();
    expect(detectNetdisk('not a url')).toBeNull();
    expect(detectNetdisk('')).toBeNull();
  });

  it('handles lanzou mirrors and the ilanzou variant', () => {
    expect(detectNetdisk('https://wwsd.lanzoue.com/iLany1e9bbbi')?.provider).toBe('lanzou');
    expect(detectNetdisk('https://www.lanzoux.com/abc?webpage=wp1&pwd=secret')).toMatchObject({
      provider: 'lanzou',
      pwd: 'secret',
      url: 'https://www.lanzoux.com/abc?webpage=wp1',
    });
    for (const raw of [
      'https://www.lanzoul.com/somekey',
      'https://webgetstore.com/somekey',
      'https://t-is.cn/somekey',
      'https://www.t-is.cn/somekey',
      'https://www.lanzouw.com/iabc?webpage=wp1',
    ]) {
      expect(detectNetdisk(raw)?.provider, raw).toBe('lanzou');
    }
    expect(detectNetdisk('https://lanzoue.com.evil.com/iabc')).toBeNull();
    expect(detectNetdisk('https://www.lanzoue.com/')).toBeNull();
    const iz = detectNetdisk('https://www.ilanzou.com/s/lGFndCM');
    expect(iz?.provider).toBe('ilanzou');
    expect(iz?.providerName).toBe('蓝奏云优享');
  });

  it('handles UC links and preserves public/hash fragments', () => {
    const nd = detectNetdisk('https://drive.uc.cn/s/e623b6da278e4?public=1#/list/share');
    expect(nd?.provider).toBe('uc');
    expect(nd?.url).toBe('https://drive.uc.cn/s/e623b6da278e4?public=1#/list/share');
    expect(nd?.pwd).toBe('');
    expect(detectNetdisk('https://fast.uc.cn/s/33197dd53ace4')?.provider).toBe('uc');
    expect(detectNetdisk('https://pan.uc.cn/s/abc')).toBeNull();
  });

  it('handles 123pan and its many mirror domains', () => {
    const basic = detectNetdisk('https://www.123pan.com/s/iaKtVv-6OECd.html?pwd=DcGe');
    expect(basic).toMatchObject({
      provider: 'pan123',
      providerName: '123网盘',
      pwd: 'DcGe',
      url: 'https://www.123pan.com/s/iaKtVv-6OECd.html',
    });
    expect(
      detectNetdisk('https://1813382308.mshare.123pan.cn/123pan/lN7UVv-pbYJ')?.provider,
    ).toBe('pan123');
    expect(
      detectNetdisk('https://1815268665.share.123pan.cn/123pan/iaKtVv-r4aCd?notoken=1'),
    ).toMatchObject({
      provider: 'pan123',
      url: 'https://1815268665.share.123pan.cn/123pan/iaKtVv-r4aCd?notoken=1',
    });
    for (const raw of [
      'https://www.123865.com/s/abc-def.html',
      'https://www.123278.com/s/lN7UVv-pbYJ.html?pwd=abcd',
      'https://www.123684.com/s/abc-def',
      'https://yun.123pan.com/s/abc-def',
      'https://www.123pan.cn/s/abc-def',
      'https://www.123952.com/s/abc-def.html',
      'https://www.123pan.com/s/abc-def#/list/share',
    ]) {
      expect(detectNetdisk(raw)?.provider, raw).toBe('pan123');
    }
    expect(detectNetdisk('https://www.123278.com/s/lN7UVv-pbYJ.html?pwd=abcd')?.pwd).toBe('abcd');
    expect(detectNetdisk('https://www.123pan.com/')).toBeNull();
    expect(detectNetdisk('https://www.123pan.com/login')).toBeNull();
    expect(detectNetdisk('https://www.123865.com.evil.com/s/abc-def')).toBeNull();
  });

  it('handles feijipan, fangcloud and lenovo', () => {
    expect(detectNetdisk('https://share.feijipan.com/s/abc123')?.provider).toBe('feijipan');
    expect(detectNetdisk('https://www.feijix.com/s/abc123')?.provider).toBe('feijipan');
    expect(detectNetdisk('https://api.feijipan.com/s/abc123')).toBeNull();
    expect(detectNetdisk('https://v2.fangcloud.com/s/abc123')?.provider).toBe('fangcloud');
    const fc = detectNetdisk('https://v2.fangcloud.cn/h5/share/abc123?password=AB12');
    expect(fc?.provider).toBe('fangcloud');
    expect(fc?.pwd).toBe('AB12');
    expect(fc?.url).toBe('https://v2.fangcloud.cn/h5/share/abc123');
    expect(detectNetdisk('https://lecloud.lenovo.com/share/4DANWdRQsHHyiFB4a')).toMatchObject({
      provider: 'lenovo',
      providerName: '联想乐云',
    });
    expect(detectNetdisk('https://lecloud.lenovo.com/mshare/xyz789')?.provider).toBe('lenovo');
    expect(detectNetdisk('https://lecloud.lenovo.com/s/xyz789')).toBeNull();
    expect(detectNetdisk('https://leclou.lenovo.com/share/xyz789')).toBeNull();
  });

  it('handles ecpan where the query lives in the hash and preserves it', () => {
    const raw =
      'https://www.ecpan.cn/web/#/yunpanProxy?path=%2F%23%2Fdrive%2Foutside&data=70017ece572737b12b30709b7f029308eJD0&isShare=1';
    const nd = detectNetdisk(raw);
    expect(nd?.provider).toBe('ecpan');
    expect(nd?.pwd).toBe('');
    expect(nd?.url).toBe(raw);
    expect(nd?.url).toContain('#/yunpanProxy?');
    expect(nd?.url).toContain('isShare=1');
    expect(nd?.url).toContain('data=70017ece572737b12b30709b7f029308eJD0');
    expect(nd?.url).not.toContain('pwd=');
    expect(
      detectNetdisk('https://www.ecpan.cn/web/#/yunpanProxy?path=%2Fdrive&data=abc&isShare=0'),
    ).toBeNull();
    expect(
      detectNetdisk('https://www.ecpan.cn/web/#/yunpanProxy?path=%2Fdrive&data=&isShare=1'),
    ).toBeNull();
    expect(detectNetdisk('https://www.ecpan.cn/web/#/index')).toBeNull();
    const encoded =
      'https://www.ecpan.cn/web/%23/yunpanProxy?path=%2F%23%2Fdrive%2Foutside&data=abc123&isShare=1';
    expect(detectNetdisk(encoded)?.provider).toBe('ecpan');
  });

  it('handles wenshushu mirrors and rejects wrong paths', () => {
    for (const raw of [
      'https://f.ws59.cn/f/f25625rv6p6',
      'https://f.ws28.cn/f/somekey123',
      'https://www.wenshushu.cn/f/abc123',
      'https://www.wenxiaozhan.net/f/testkey1',
      'https://www.wss.show/f/testkey3',
      'https://www.ws28.cn/f/testkey4',
      'https://www.wss.email/f/testkey5',
      'https://www.wss1.cn/f/testkey6',
      'https://www.wss.cc/f/testkey8',
      'https://www.wss.pet/f/testkey9',
      'https://www.wss.ink/f/testkey10',
      'https://www.wenxiaozhan.com/f/testkey11',
      'https://www.wenshushu.com/f/testkey12',
      'https://www.wss.zone/f/testkey13',
    ]) {
      expect(detectNetdisk(raw)?.provider, raw).toBe('wenshushu');
    }
    expect(detectNetdisk('https://www.wenshushu.cn/x/abc123')).toBeNull();
    expect(detectNetdisk('https://www.evil.com/f/abc123')).toBeNull();
  });

  it('handles ctfile and only strips bare p for ctfile-family hosts', () => {
    const ct = detectNetdisk(
      'https://url94.ctfile.com/d/64115194-164803691-48508c?p=7609&d=164803691&fk=decb36',
    );
    expect(ct).toMatchObject({
      provider: 'ctfile',
      pwd: '7609',
      url: 'https://url94.ctfile.com/d/64115194-164803691-48508c?d=164803691&fk=decb36',
    });
    expect(detectNetdisk('https://545c.com/file/4015376-131945810?p=ab12')?.pwd).toBe('ab12');
    expect(detectNetdisk('https://www.ctfile.com/file/123456?p=ab12')?.url).toBe(
      'https://www.ctfile.com/file/123456',
    );
    expect(detectNetdisk('https://ghpym.com/f/abc123')?.provider).toBe('ctfile');
    const nonCt = detectNetdisk('https://pan.quark.cn/s/abc123?p=1234');
    expect(nonCt?.url).toBe('https://pan.quark.cn/s/abc123?p=1234');
    expect(nonCt?.pwd).toBe('');
  });

  it('handles ysepan user subdomains only', () => {
    expect(detectNetdisk('https://qaiu.ysepan.com/')).toMatchObject({
      provider: 'ysepan',
      providerName: '永硕E盘',
      url: 'https://qaiu.ysepan.com/',
    });
    for (const raw of [
      'http://sohehe4.ys168.com',
      'https://demo.cccpan.com/',
      'https://space.ysupan.com',
      'https://user.uupan.net/',
      'https://ok.ysok.net',
    ]) {
      expect(detectNetdisk(raw)?.provider, raw).toBe('ysepan');
    }
    expect(detectNetdisk('https://www.ysepan.com/')).toBeNull();
    expect(detectNetdisk('https://api.ysepan.com/')).toBeNull();
    expect(detectNetdisk('https://c6.ysepan.com/api/ml/mldq')).toBeNull();
    expect(detectNetdisk('https://ys-c.ysepan.com/wap/qaiu/x')).toBeNull();
    expect(detectNetdisk('https://ysepan.com/')).toBeNull();
    expect(detectNetdisk('https://qaiu.evil.com/')).toBeNull();
    expect(detectNetdisk('https://a.b.ysepan.com/')).toBeNull();
  });

  it('handles QQ mail drive, QQ file and Feishu links', () => {
    const qq = detectNetdisk('https://wx.mail.qq.com/s?k=uAG9JR42Rqgt010mFp');
    expect(qq?.provider).toBe('qqmail');
    expect(qq?.url).toBe('https://wx.mail.qq.com/s?k=uAG9JR42Rqgt010mFp');
    expect(detectNetdisk('https://iwx.mail.qq.com/ftn/download?x=1&y=2')?.provider).toBe('qqmail');
    expect(detectNetdisk('https://wx.mail.qq.com/s?x=1')).toBeNull();
    expect(detectNetdisk('https://qfile.qq.com/q/abc123')?.provider).toBe('qqfile');
    const fs = detectNetdisk(
      'https://kcncuknojm60.feishu.cn/file/VnCxbt35KoowKoxldO3c3C7VnMc?from=from_copylink',
    );
    expect(fs?.provider).toBe('feishu');
    expect(fs?.url).toBe(
      'https://kcncuknojm60.feishu.cn/file/VnCxbt35KoowKoxldO3c3C7VnMc?from=from_copylink',
    );
    expect(
      detectNetdisk('https://pokepangle.feishu.cn/drive/folder/RQSKf8EQ4l7dMedqzHucpMbancg')
        ?.provider,
    ).toBe('feishu');
    expect(detectNetdisk('https://xxx.feishu.cn/docs/abc123')).toBeNull();
    expect(detectNetdisk('https://feishu.cn/file/abc123')).toBeNull();
    expect(detectNetdisk('https://evil.com/file/abc123')).toBeNull();
  });

  it('handles WPS, Chaoxing, Google Drive, OneDrive, Dropbox and iCloud', () => {
    const wps = detectNetdisk('https://www.kdocs.cn/l/ck0azivLlDi3?from=share');
    expect(wps?.provider).toBe('wps');
    expect(wps?.url).toBe('https://www.kdocs.cn/l/ck0azivLlDi3?from=share');
    expect(detectNetdisk('https://www.kdocs.cn/api/office/file/ck0azivLlDi3/download')).toBeNull();

    expect(
      detectNetdisk('https://pan-yz.chaoxing.com/external/m/file/953658049102462976')?.provider,
    ).toBe('chaoxing');
    expect(
      detectNetdisk(
        'https://pan-yz.cldisk.com/v2/external/resourceDetail.html?foo=1&objectId=12345',
      )?.provider,
    ).toBe('chaoxing');
    expect(
      detectNetdisk('https://pan-yz.cldisk.com/v2/external/resourceDetail.html?foo=1'),
    ).toBeNull();

    const gd = detectNetdisk('https://drive.google.com/file/d/abc123/view?usp=sharing');
    expect(gd?.provider).toBe('googledrive');
    expect(gd?.url).toBe('https://drive.google.com/file/d/abc123/view?usp=sharing');
    expect(
      detectNetdisk('https://adsd.drive.google.com/file/d/151bR-nk-tOBm9QAFaozJIVt2WYyCMkoz/view')
        ?.provider,
    ).toBe('googledrive');
    expect(detectNetdisk('https://drive.google.com/drive/folders/abc123')).toBeNull();

    const od = detectNetdisk('https://1drv.ms/w/s!Alg0feQmCv2rnRFd60DQOmMa-Oh_?e=buaRtp');
    expect(od?.provider).toBe('onedrive');
    expect(od?.url).toBe('https://1drv.ms/w/s!Alg0feQmCv2rnRFd60DQOmMa-Oh_?e=buaRtp');

    const dropboxRaw =
      'https://www.dropbox.com/scl/fi/cwnbms1yn8u6rcatzyta7/emqx-5.0.26-el7-amd64.tar.gz?rlkey=3uoi4bxz5mv93jmlaws0nlol1&e=8&st=fe0lclc2&dl=0';
    const db = detectNetdisk(dropboxRaw);
    expect(db?.provider).toBe('dropbox');
    expect(db?.pwd).toBe('');
    expect(db?.url).toBe(dropboxRaw);
    expect(db?.url).toContain('rlkey=3uoi4bxz5mv93jmlaws0nlol1');
    expect(db?.url).toContain('e=8');
    expect(db?.url).toContain('dl=0');
    const dbWithPwd = detectNetdisk(dropboxRaw + '&pwd=ab12');
    expect(dbWithPwd?.pwd).toBe('ab12');
    expect(dbWithPwd?.url).toBe(dropboxRaw);
    expect(
      detectNetdisk('https://www.dropbox.com/scl/fi/cwnbms1yn8u6rcatzyta7/file.zip?dl=0'),
    ).toBeNull();

    const ic = detectNetdisk('https://www.icloud.com/iclouddrive/0abc_DEF-123#fonts');
    expect(ic?.provider).toBe('icloud');
    expect(ic?.url).toBe('https://www.icloud.com/iclouddrive/0abc_DEF-123#fonts');
    expect(detectNetdisk('https://www.icloud.com.cn/iclouddrive/abc#/folder')?.provider).toBe(
      'icloud',
    );
  });

  it('handles music shares from NetEase, QQ Music, Kugou, Kuwo and Migu', () => {
    expect(detectNetdisk('https://163cn.tv/abc123')?.provider).toBe('netease');
    const hashShare = detectNetdisk('https://music.163.com/#/song?id=12345');
    expect(hashShare?.provider).toBe('netease');
    expect(hashShare?.url).toBe('https://music.163.com/#/song?id=12345');
    const mobile = detectNetdisk('https://y.music.163.com/song?id=12345&uct2=abc');
    expect(mobile?.provider).toBe('netease');
    expect(mobile?.url).toBe('https://y.music.163.com/song?id=12345&uct2=abc');
    expect(detectNetdisk('https://music.163.com/m/song?id=12345')?.provider).toBe('netease');
    expect(detectNetdisk('https://music.163.com/#/album?id=1')).toBeNull();
    expect(detectNetdisk('https://music.163.com/song/media/outer/url?id=12345')).toBeNull();
    // A pwd placed inside the hash query is moved out while the hash route survives.
    const hashPwd = detectNetdisk('https://music.163.com/#/song?id=12345&pwd=ab12');
    expect(hashPwd).toMatchObject({
      provider: 'netease',
      pwd: 'ab12',
      url: 'https://music.163.com/#/song?id=12345',
    });

    const qqShort = detectNetdisk('https://c6.y.qq.com/base/fcgi-bin/u?__=abc123');
    expect(qqShort?.provider).toBe('qqmusic');
    expect(qqShort?.url).toBe('https://c6.y.qq.com/base/fcgi-bin/u?__=abc123');
    expect(detectNetdisk('https://c6.y.qq.com/base/fcgi-bin/u?x=1')).toBeNull();
    expect(
      detectNetdisk('https://y.qq.com/n/ryqq/songDetail/000XjcLg0fbRjv?songtype=0')?.provider,
    ).toBe('qqmusic');

    const kg = detectNetdisk('https://t1.kugou.com/song.html?id=abc123#6ed9gna4');
    expect(kg?.provider).toBe('kugou');
    expect(kg?.url).toBe('https://t1.kugou.com/song.html?id=abc123#6ed9gna4');
    expect(detectNetdisk('https://www.kugou.com/share/2bi8Fe9CSV3.html?id=2bi8Fe9CSV3#6ed9gna4')?.provider).toBe(
      'kugou',
    );
    expect(detectNetdisk('https://www.kugou.com/mixsong/2bi8Fe9CSV3.html')?.provider).toBe('kugou');
    expect(detectNetdisk('https://t1.kugou.com/song.html?x=1')).toBeNull();

    expect(detectNetdisk('https://kuwo.cn/play_detail/395500809')?.provider).toBe('kuwo');
    expect(detectNetdisk('https://m.kuwo.cn/newh5app/play_detail/318448522')?.provider).toBe('kuwo');
    expect(detectNetdisk('https://music.migu.cn/v3/music/song/6326951FKBJ?channelId=001002H')).toMatchObject(
      { provider: 'migu' },
    );
    expect(detectNetdisk('https://music.migu.cn/v3/music/album/1')).toBeNull();
  });

  it('supports the optional upstream extras without guessing unknown domains', () => {
    expect(detectNetdisk('https://115.com/s/abc123?password=ab12')).toMatchObject({
      provider: 'pan115',
      pwd: 'ab12',
      url: 'https://115.com/s/abc123',
    });
    expect(detectNetdisk('https://cowtransfer.com/s/9a644fe3e3a748')?.provider).toBe('cowtransfer');
    expect(detectNetdisk('https://www.vyuyun.com/s/QMa6ie?password=I4KG7H')).toMatchObject({
      provider: 'vyuyun',
      pwd: 'I4KG7H',
      url: 'https://www.vyuyun.com/s/QMa6ie',
    });
    expect(detectNetdisk('https://pan.huang1111.cn/s/g31PcQ')?.provider).toBe('cloudreve');
    expect(detectNetdisk('https://pan.seeoss.com/s/abc')?.provider).toBe('cloudreve');
    for (const raw of [
      'https://pan.baidu.com/s/1abc',
      'https://www.aliyundrive.com/s/abc',
      'https://example.com/s/abc123',
      'https://example.com/share/abc123?pwd=abcd',
    ]) {
      expect(detectNetdisk(raw), raw).toBeNull();
    }
  });
});

describe('extractPassword', () => {
  it('recognizes Chinese labels, English labels and URL parameters', () => {
    expect(extractPassword('链接：https://pan.quark.cn/s/abc 提取码：Qk88')).toBe('Qk88');
    expect(extractPassword('访问码: AB12')).toBe('AB12');
    expect(extractPassword('密码=1234')).toBe('1234');
    expect(extractPassword('pwd=abcd')).toBe('abcd');
    expect(extractPassword('password: abcd')).toBe('abcd');
    expect(extractPassword('passcode：Z9x8')).toBe('Z9x8');
    expect(extractPassword('PASSWORD=Ab12')).toBe('Ab12');
    expect(extractPassword('https://pan.example.com/s/abc?pwd=ef56&x=1')).toBe('ef56');
    expect(extractPassword('password=abc123&next=1')).toBe('abc123');
    expect(extractPassword('密码为1234')).toBe('1234');
    expect(extractPassword('提取码是：abcd')).toBe('abcd');
    expect(extractPassword('提取码：【ab12】')).toBe('ab12');
    expect(extractPassword('【提取码】ab12')).toBe('ab12');
    expect(extractPassword('访问码：a1b2c3，请尽快保存')).toBe('a1b2c3');
  });

  it('accepts only 2–16 alphanumerics and avoids over-greedy matches', () => {
    expect(extractPassword('提取码：a')).toBe('');
    expect(extractPassword('pwd=abcdefghijklmnopq')).toBe('');
    expect(extractPassword('pwd=abcdefghijklmnop')).toBe('abcdefghijklmnop');
    expect(extractPassword('提取码：abcd1234')).toBe('abcd1234');
    expect(extractPassword('没有提取码')).toBe('');
    expect(extractPassword('请勿泄露密码')).toBe('');
    expect(extractPassword('密码错误，请重试')).toBe('');
    expect(extractPassword('mypwd=abcd')).toBe('');
    expect(extractPassword('xpassword=abcd')).toBe('');
    expect(extractPassword('密码：ab_cd')).toBe('ab');
  });

  it('prefers explicit labels over a bare 密码 elsewhere in the text', () => {
    expect(extractPassword('解压密码：zip123 提取码：Sh99')).toBe('Sh99');
    expect(extractPassword('解压密码：zip123')).toBe('zip123');
    expect(extractPassword('')).toBe('');
    expect(extractPassword('   ')).toBe('');
  });
});

describe('extractPassword · ReDoS regression (linear time)', () => {
  const takeMs = (fn: () => void): number => {
    const started = performance.now();
    fn();
    return performance.now() - started;
  };

  it('keeps normal extraction with long or unusual whitespace runs', () => {
    expect(extractPassword(`提取码${' '.repeat(5000)}abcd`)).toBe('abcd');
    expect(extractPassword('提取码\t\n\u3000abcd')).toBe('abcd');
    expect(extractPassword(`pwd${' '.repeat(500)} = ab12`)).toBe('ab12');
    expect(extractPassword(`password${' '.repeat(5000)}: ab12`)).toBe('ab12');
    expect(extractPassword(`密码${' '.repeat(5000)}为 ab12`)).toBe('ab12');
    expect(extractPassword(`提取码${' '.repeat(5000)}：【ab12】`)).toBe('ab12');
    expect(extractPassword('密码：ab_cd')).toBe('ab');
    expect(extractPassword(`解压密码：zip123${' '.repeat(5000)}提取码：Sh99`)).toBe('Sh99');
    // Beyond the 16K normalized-char budget the tail is ignored by design;
    // normal UI text windows are well under 1K characters.
    expect(extractPassword('x'.repeat(60000) + ' 提取码：abcd')).toBe('');
  });

  it('rejects label + 500/5000 spaces + ": a" in <50ms per call', () => {
    // Warm up the regex engine so the measurement reflects algorithmic cost.
    expect(extractPassword('提取码 a')).toBe('');
    for (const spaces of [500, 5000]) {
      for (const label of [
        '提取码',
        '提取密码',
        '访问码',
        '访问密码',
        '分享密码',
        '分享码',
        '口令',
        '密码',
        'pwd',
        'password',
        'passcode',
      ]) {
        const input = `${label}${' '.repeat(spaces)}: a`;
        let result = 'unset';
        const elapsed = takeMs(() => {
          result = extractPassword(input);
        });
        expect(result, `${label} + ${spaces} spaces`).toBe('');
        expect(elapsed, `${label} + ${spaces} spaces took ${elapsed.toFixed(2)}ms`).toBeLessThan(50);
      }
    }
  });

  it('processes 400 adversarial inputs within a reasonable total budget', () => {
    const labels = [
      '提取码',
      '提取密码',
      '访问码',
      '访问密码',
      '分享密码',
      '分享码',
      '口令',
      '密码',
      'pwd',
      'password',
      'passcode',
    ];
    const tails = [': a', '= a', '：a', '为 a', '【a】', ': abcdefghijklmnopq', '= 中文', '', ': a_b'];
    const spaceCounts = [0, 1, 2, 7, 64, 500, 1000, 5000];
    const inputs: string[] = [];
    outer: for (const spaces of spaceCounts) {
      for (const label of labels) {
        for (const tail of tails) {
          inputs.push(`${label}${' '.repeat(spaces)}${tail}`);
          if (inputs.length >= 400) break outer;
        }
      }
    }
    expect(inputs).toHaveLength(400);
    const wrong: string[] = [];
    let total = 0;
    for (const input of inputs) {
      let result = '';
      total += takeMs(() => {
        result = extractPassword(input);
      });
      if (result !== '') wrong.push(`${JSON.stringify(input)} -> ${result}`);
    }
    expect(wrong).toEqual([]);
    expect(total, `400 adversarial inputs took ${total.toFixed(2)}ms`).toBeLessThan(500);
  });
});

describe('makeNetdiskId / makeParseKey', () => {
  it('derives ids independent of extraction code and query order', () => {
    const a = makeNetdiskId('https://pan.quark.cn/s/abc123');
    expect(a).toMatch(/^[0-9a-f]{16}$/);
    expect(makeNetdiskId('https://pan.quark.cn/s/abc123?pwd=Qk88')).toBe(a);
    expect(makeNetdiskId('https://pan.quark.cn/s/abc123?pwd=Qk88&password=zz11')).toBe(a);
    expect(makeNetdiskId('https://pan.quark.cn/s/abc123/')).toBe(a);
    expect(makeNetdiskId('https://pan.quark.cn/s/abc123?b=2&a=1')).toBe(
      makeNetdiskId('https://pan.quark.cn/s/abc123?a=1&b=2'),
    );
    expect(makeNetdiskId('https://pan.quark.cn/s/other')).not.toBe(a);
    expect(makeNetdiskId('https://pan.quark.cn/s/abc123?pwd=Qk88')).toBe(
      makeNetdiskId(detectNetdisk('https://pan.quark.cn/s/abc123?pwd=Qk88')!.url),
    );
  });

  it('keeps hash-only share data and Dropbox rlkey in the identity', () => {
    const hashId = makeNetdiskId('https://music.163.com/#/song?id=12345');
    expect(hashId).toBe(makeNetdiskId('https://music.163.com/#/song?id=12345&pwd=ab12'));
    expect(hashId).not.toBe(makeNetdiskId('https://music.163.com/#/song?id=54321'));
    const rlkeyA = makeNetdiskId(
      'https://www.dropbox.com/scl/fi/id/file.zip?rlkey=AAAA&dl=0',
    );
    const rlkeyB = makeNetdiskId(
      'https://www.dropbox.com/scl/fi/id/file.zip?rlkey=BBBB&dl=0',
    );
    expect(rlkeyA).not.toBe(rlkeyB);
    expect(rlkeyA).toBe(
      makeNetdiskId('https://www.dropbox.com/scl/fi/id/file.zip?pwd=ab12&dl=0&rlkey=AAAA'),
    );
  });

  it('makeParseKey hashes `${shareUrl}\\n${pwd}`', () => {
    const url = 'https://pan.quark.cn/s/abc123';
    expect(makeParseKey(url, 'Qk88')).toBe(hashString(`${url}\nQk88`));
    expect(makeParseKey(url, 'Qk88')).toMatch(/^[0-9a-f]{16}$/);
    expect(makeParseKey(url, 'Qk88')).not.toBe(makeParseKey(url, 'Other1'));
    expect(makeParseKey(url, 'Qk88')).not.toBe(makeParseKey('https://pan.quark.cn/s/other', 'Qk88'));
    expect(makeParseKey(url, '')).toBe(hashString(`${url}\n`));
  });
});

/* ------------------------------------------------------------------ */
/* parser.ts                                                           */
/* ------------------------------------------------------------------ */

const ORIGIN = 'https://lz.qaiu.top';
const SHARE = 'https://pan.quark.cn/s/abc123';
const NOW = 1700000000000;

describe('parser origins and URL builders', () => {
  it('normalizes http(s) origins and rejects anything else', () => {
    expect(normalizeParserOrigin('https://lz.qaiu.top/')).toBe('https://lz.qaiu.top');
    expect(normalizeParserOrigin('https://lz.qaiu.top/some/path?x=1#y')).toBe('https://lz.qaiu.top');
    expect(normalizeParserOrigin('  http://127.0.0.1:6401/  ')).toBe('http://127.0.0.1:6401');
    expect(normalizeParserOrigin('http://localhost:6401/api')).toBe('http://localhost:6401');
    for (const bad of ['', '   ', 'lz.qaiu.top', 'ftp://lz.qaiu.top', 'javascript:alert(1)', 'http://']) {
      expect(() => normalizeParserOrigin(bad), bad).toThrowError('请输入有效的 http(s) 解析服务地址');
    }
  });

  it('resolves public/custom origins and falls back to public for invalid custom values', () => {
    expect(
      resolveParserOrigin({ parserMode: 'public', customParserOrigin: 'http://127.0.0.1:6401' }),
    ).toBe(PUBLIC_PARSER_ORIGIN);
    expect(
      resolveParserOrigin({ parserMode: 'custom', customParserOrigin: 'http://127.0.0.1:6401/path' }),
    ).toBe('http://127.0.0.1:6401');
    expect(
      resolveParserOrigin({ parserMode: 'custom', customParserOrigin: 'not a url' }),
    ).toBe(PUBLIC_PARSER_ORIGIN);
    expect(
      resolveParserOrigin({ parserMode: 'custom', customParserOrigin: 'ftp://127.0.0.1' }),
    ).toBe(PUBLIC_PARSER_ORIGIN);
  });

  it('builds parser JSON URLs with complete URL encoding and keeps hashes inside url=', () => {
    const share =
      'https://www.ecpan.cn/web/#/yunpanProxy?path=%2F%23%2Fdrive%2Foutside&data=abc123&isShare=1';
    const built = buildParserJsonUrl('https://lz.qaiu.top/', share, 'a b&c');
    const parsed = new URL(built);
    expect(`${parsed.origin}${parsed.pathname}`).toBe('https://lz.qaiu.top/json/parser');
    expect(parsed.searchParams.get('url')).toBe(share);
    expect(parsed.searchParams.get('pwd')).toBe('a b&c');
    expect(built.startsWith('https://lz.qaiu.top/json/parser?url=')).toBe(true);
    expect(built).toContain('&pwd=a%20b%26c');
    expect(built).not.toContain('#');

    const noPwd = buildParserJsonUrl('https://lz.qaiu.top', SHARE);
    expect(noPwd).toBe(
      `https://lz.qaiu.top/json/parser?url=${encodeURIComponent(SHARE)}&pwd=`,
    );
    expect(new URL(noPwd).searchParams.get('pwd')).toBe('');
  });

  it('builds folder list, test and file-down-info URLs', () => {
    expect(buildFolderListUrl('https://lz.qaiu.top/', 'https://www.123pan.com/s/x', 'DcGe')).toBe(
      'https://lz.qaiu.top/v2/getFileList?url=https%3A%2F%2Fwww.123pan.com%2Fs%2Fx&pwd=DcGe',
    );
    expect(buildFolderListUrl('https://lz.qaiu.top/', 'https://pan.quark.cn/s/abc')).toBe(
      'https://lz.qaiu.top/v2/getFileList?url=https%3A%2F%2Fpan.quark.cn%2Fs%2Fabc&pwd=',
    );
    expect(buildParserTestUrl('https://lz.qaiu.top/')).toBe(
      'https://lz.qaiu.top/v2/statisticsInfo',
    );
    expect(buildFileDownInfoUrl('https://lz.qaiu.top/', 'ye', 'ab/c=')).toBe(
      'https://lz.qaiu.top/v2/getFileDownInfo/ye/ab%2Fc%3D',
    );
  });

  it('extracts same-origin folder file endpoints', () => {
    expect(
      extractFolderFileEndpoint(
        'https://lz.qaiu.top/v2/redirectUrl/ye/eyJhIjoxfQ?x=1',
        'https://lz.qaiu.top/',
      ),
    ).toEqual({ origin: 'https://lz.qaiu.top', type: 'ye', param: 'eyJhIjoxfQ' });
    expect(
      extractFolderFileEndpoint(
        'https://lz.qaiu.top/v2/getFileDownInfo/lz/abc%3D%3D',
        'https://lz.qaiu.top',
      ),
    ).toEqual({ origin: 'https://lz.qaiu.top', type: 'lz', param: 'abc==' });
    expect(
      extractFolderFileEndpoint('https://lz.qaiu.top/v2/redirectUrl/ye/abc/', 'https://lz.qaiu.top'),
    ).toEqual({ origin: 'https://lz.qaiu.top', type: 'ye', param: 'abc' });
    // Relative parserUrl is resolved against the configured origin.
    expect(
      extractFolderFileEndpoint('/v2/redirectUrl/ye/MOCK_REPORT', 'https://lz.qaiu.top/'),
    ).toEqual({ origin: 'https://lz.qaiu.top', type: 'ye', param: 'MOCK_REPORT' });
    // Cross-origin, cross-port, cross-protocol and malformed values are rejected.
    expect(
      extractFolderFileEndpoint('https://evil.example/v2/redirectUrl/ye/abc', 'https://lz.qaiu.top'),
    ).toBeNull();
    expect(
      extractFolderFileEndpoint('http://127.0.0.1:6402/v2/redirectUrl/ye/abc', 'http://127.0.0.1:6401'),
    ).toBeNull();
    expect(
      extractFolderFileEndpoint('http://lz.qaiu.top/v2/redirectUrl/ye/abc', 'https://lz.qaiu.top'),
    ).toBeNull();
    expect(
      extractFolderFileEndpoint('https://lz.qaiu.top/v2/other/ye/abc', 'https://lz.qaiu.top'),
    ).toBeNull();
    expect(
      extractFolderFileEndpoint('https://lz.qaiu.top/v2/redirectUrl/ye/abc/extra', 'https://lz.qaiu.top'),
    ).toBeNull();
    expect(extractFolderFileEndpoint('not a url', 'https://lz.qaiu.top')).toBeNull();
    expect(extractFolderFileEndpoint('https://lz.qaiu.top/v2/redirectUrl/ye/abc', 'not a url')).toBeNull();
    expect(extractFolderFileEndpoint('', 'https://lz.qaiu.top')).toBeNull();
  });
});

describe('hintForError', () => {
  it('maps login/cookie/member errors to a login hint', () => {
    for (const message of [
      'auths.qk.cookie missing',
      '请配置 Cookie 后重试',
      '需要登录后才能下载',
      '该资源仅会员可取',
      'SVIP 专享',
      'VIP only',
      '错误码 23018',
      'cookie expired',
    ]) {
      expect(hintForError(message), message).toContain('登录');
    }
  });

  it('maps rate limit, expiry and unsupported errors to their hints', () => {
    for (const message of ['HTTP 429', '请求过于频繁', '触发限流', 'Too Many Requests']) {
      expect(hintForError(message), message).toContain('频繁');
    }
    for (const message of ['分享已失效', '文件不存在', '内容违规']) {
      expect(hintForError(message), message).toContain('失效');
    }
    for (const message of ['未找到解析器', '暂不支持该网盘', '无法识别该链接']) {
      expect(hintForError(message), message).toContain('不支持');
    }
  });

  it('falls back to the generic hint', () => {
    expect(hintForError('')).toBe('解析失败，可稍后重试或切换解析节点。');
    expect(hintForError('提取码错误')).toBe('解析失败，可稍后重试或切换解析节点。');
    expect(hintForError(undefined as unknown as string)).toBe(
      '解析失败，可稍后重试或切换解析节点。',
    );
  });
});

describe('parseParserJson', () => {
  const successPayload = () => ({
    code: 200,
    msg: 'success',
    success: true,
    count: 0,
    data: {
      shareKey: 'qk:abc123',
      directLink: 'https://dl.example.com/file?token=abc',
      cacheHit: true,
      expires: '2026-12-31 23:59:59',
      expiration: 1798732799000,
      fileInfo: { fileName: '设计素材合集.zip', size: 12345678, sizeStr: '11.8 MB' },
      otherParam: {
        downloadHeaders: { 'X-Mock-Header': 'must-not-be-stored' },
        curlCommand: 'curl -H "X-Mock-Header: must-not-be-stored" ...',
      },
      needDownloader: true,
    },
    timestamp: NOW,
  });

  it('maps a realistic single-file success response', () => {
    const record = parseParserJson(successPayload(), ORIGIN, SHARE, 'Qk88', NOW);
    expect(record).toMatchObject({
      key: makeParseKey(SHARE, 'Qk88'),
      shareUrl: SHARE,
      pwd: 'Qk88',
      parserOrigin: ORIGIN,
      status: 'success',
      directLink: 'https://dl.example.com/file?token=abc',
      fileName: '设计素材合集.zip',
      size: 12345678,
      sizeStr: '11.8 MB',
      expires: '2026-12-31 23:59:59',
      expiration: 1798732799000,
      cacheHit: true,
      shareKey: 'qk:abc123',
      needDownloader: true,
      hasDownloadHeaders: true,
      updatedAt: NOW,
    });
    expect(record.hint).toBeUndefined();
    expect(record.files).toBeUndefined();
    // Header names and values never leak into the stored record.
    const serialized = JSON.stringify(record);
    expect(serialized).not.toContain('must-not-be-stored');
    expect(serialized).not.toContain('X-Mock-Header');
    expect(serialized).not.toContain('downloadHeaders');
    expect(serialized).not.toContain('curlCommand');
  });

  it('reads hasDownloadHeaders from data.downloadHeaders when otherParam has none', () => {
    const record = parseParserJson(
      {
        success: true,
        data: {
          directLink: 'https://dl.example.com/a.bin',
          downloadHeaders: { Cookie: 'secret-cookie-value' },
        },
      },
      ORIGIN,
      SHARE,
      '',
      NOW,
    );
    expect(record.status).toBe('success');
    expect(record.hasDownloadHeaders).toBe(true);
    expect(record.needDownloader).toBe(false);
    expect(JSON.stringify(record)).not.toContain('secret-cookie-value');

    const empty = parseParserJson(
      { success: true, data: { directLink: 'https://dl.example.com/a.bin', downloadHeaders: {} } },
      ORIGIN,
      SHARE,
      '',
      NOW,
    );
    expect(empty.hasDownloadHeaders).toBe(false);
    expect(empty.needDownloader).toBe(false);

    // An empty otherParam.downloadHeaders object must not hide top-level downloadHeaders.
    const nestedEmpty = parseParserJson(
      {
        success: true,
        data: {
          directLink: 'https://dl.example.com/a.bin',
          otherParam: { downloadHeaders: {} },
          downloadHeaders: { Referer: 'https://example.com/' },
        },
      },
      ORIGIN,
      SHARE,
      '',
      NOW,
    );
    expect(nestedEmpty.hasDownloadHeaders).toBe(true);
    expect(JSON.stringify(nestedEmpty)).not.toContain('Referer');
    expect(JSON.stringify(nestedEmpty)).not.toContain('https://example.com/');

    // Either source having keys is enough; the flag stays a boolean.
    for (const [otherHeaders, topHeaders, expected] of [
      [{ X: 'a' }, {}, true],
      [{}, { Referer: 'b' }, true],
      [{}, {}, false],
      [undefined, { Referer: 'c' }, true],
      [{}, undefined, false],
    ] as const) {
      const rec = parseParserJson(
        {
          success: true,
          data: {
            directLink: 'https://dl.example.com/a.bin',
            otherParam: otherHeaders === undefined ? {} : { downloadHeaders: otherHeaders },
            downloadHeaders: topHeaders,
          },
        },
        ORIGIN,
        SHARE,
        '',
        NOW,
      );
      expect(rec.hasDownloadHeaders, JSON.stringify([otherHeaders, topHeaders])).toBe(expected);
      expect(typeof rec.hasDownloadHeaders).toBe('boolean');
      expect(JSON.stringify(rec)).not.toContain('downloadHeaders');
    }
  });

  it('accepts success by code===200 or success===true and all direct-link aliases', () => {
    const links = ['directLink', 'downloadUrl', 'url', 'link'] as const;
    for (const key of links) {
      const payload = {
        code: 500,
        success: true,
        data: { [key]: 'https://dl.example.com/alias' },
      };
      const rec = parseParserJson(payload, ORIGIN, SHARE, 'ab12', NOW);
      expect(rec.status, key).toBe('success');
      expect(rec.directLink, key).toBe('https://dl.example.com/alias');
    }
    const byCode = parseParserJson(
      { code: 200, msg: 'success', data: { downloadUrl: 'https://dl.example.com/by-code' } },
      ORIGIN,
      SHARE,
      '',
      NOW,
    );
    expect(byCode.status).toBe('success');
    expect(byCode.directLink).toBe('https://dl.example.com/by-code');
    expect(byCode.cacheHit).toBeUndefined();
    expect(byCode.expiration).toBeUndefined();
    expect(byCode.fileName).toBeUndefined();
  });

  it('rejects success envelopes without a valid http(s) direct link', () => {
    for (const data of [
      null,
      undefined,
      [],
      { directLink: 'ftp://dl.example.com/a' },
      { directLink: 'javascript:alert(1)' },
      { directLink: '/files/relative.bin' },
      { fileInfo: { fileName: 'no-link.zip' } },
    ]) {
      const rec = parseParserJson(
        { code: 200, success: true, msg: 'success', data },
        ORIGIN,
        SHARE,
        'Qk88',
        NOW,
      );
      expect(rec.status, JSON.stringify(data)).toBe('error');
      expect(rec.directLink).toBeUndefined();
      expect(rec.message).toBe('解析服务未返回有效的直链。');
      expect(rec.hint).toBe('解析失败，可稍后重试或切换解析节点。');
      expect(rec.key).toBe(makeParseKey(SHARE, 'Qk88'));
    }
  });

  it('maps HTTP-500-style error envelopes with message and hints', () => {
    const extract = parseParserJson(
      {
        code: 500,
        msg: '夸克网盘-qk: 提取码错误，请检查后重试',
        success: false,
        data: null,
      },
      ORIGIN,
      SHARE,
      'bad1',
      NOW,
    );
    expect(extract.status).toBe('error');
    expect(extract.directLink).toBeUndefined();
    expect(extract.message).toBe('夸克网盘-qk: 提取码错误，请检查后重试');
    expect(extract.hint).toBe('解析失败，可稍后重试或切换解析节点。');
    expect(extract.updatedAt).toBe(NOW);
    expect(extract.pwd).toBe('bad1');

    const login = parseParserJson(
      {
        code: 500,
        msg: '该分享需要登录后下载，请配置 auths.qk.cookie（HTTP 5112）',
        success: false,
        data: null,
      },
      ORIGIN,
      SHARE,
      '',
      NOW,
    );
    expect(login.status).toBe('error');
    expect(login.hint).toContain('登录');
    expect(login.message).toContain('auths.qk.cookie');

    const rate = parseParserJson(
      { code: 429, success: false, msg: 'Too Many Requests', data: null },
      ORIGIN,
      SHARE,
      '',
      NOW,
    );
    expect(rate.hint).toContain('频繁');
    // Even a generic message gets a rate-limit hint when the envelope code is 429.
    const rateByCode = parseParserJson(
      { code: 429, success: false, msg: '请稍后再试', data: null },
      ORIGIN,
      SHARE,
      '',
      NOW,
    );
    expect(rateByCode.hint).toContain('频繁');

    const expired = parseParserJson(
      { code: 500, success: false, msg: '分享链接已失效', data: null },
      ORIGIN,
      SHARE,
      '',
      NOW,
    );
    expect(expired.hint).toContain('失效');

    const unsupported = parseParserJson(
      { code: 404, success: false, msg: '未找到解析器，请确认链接格式', data: null },
      ORIGIN,
      SHARE,
      '',
      NOW,
    );
    expect(unsupported.hint).toContain('不支持');
  });

  it('does not trust a success flag when the envelope failed, and truncates long messages', () => {
    const failed = parseParserJson(
      { code: 500, success: false, msg: 'upstream failed', data: { directLink: 'https://dl.example.com/x' } },
      ORIGIN,
      SHARE,
      '',
      NOW,
    );
    expect(failed.status).toBe('error');
    expect(failed.directLink).toBeUndefined();
    expect(failed.message).toBe('upstream failed');

    const longMsg = '错误详情'.repeat(300);
    const truncated = parseParserJson(
      { code: 500, success: false, msg: longMsg, data: null },
      ORIGIN,
      SHARE,
      '',
      NOW,
    );
    expect(truncated.status).toBe('error');
    expect(truncated.message).toHaveLength(500);
    expect(truncated.message).toBe(longMsg.slice(0, 500));
    expect(truncated.hint).toBe('解析失败，可稍后重试或切换解析节点。');

    const failedNoCode = parseParserJson(
      { success: false, msg: 'failed', data: { directLink: 'https://dl.example.com/x' } },
      ORIGIN,
      SHARE,
      '',
      NOW,
    );
    expect(failedNoCode.status).toBe('error');
    expect(failedNoCode.message).toBe('failed');
  });

  it('handles non-object payloads and uses an injected now', () => {
    for (const payload of [null, undefined, 'oops', 42, true, []]) {
      const rec = parseParserJson(payload, ORIGIN, SHARE, 'Qk88', 123456789);
      expect(rec.status).toBe('error');
      expect(rec.message).toBeTruthy();
      expect(rec.hint).toBe('解析失败，可稍后重试或切换解析节点。');
      expect(rec.updatedAt).toBe(123456789);
      expect(rec.key).toBe(makeParseKey(SHARE, 'Qk88'));
      expect(rec.directLink).toBeUndefined();
    }
    const defaultNow = parseParserJson(successPayload(), ORIGIN, SHARE, 'Qk88');
    expect(defaultNow.status).toBe('success');
    expect(defaultNow.updatedAt).toBeGreaterThan(1_600_000_000_000);
  });
});

describe('parseFolderListJson', () => {
  const folderPayload = () => ({
    code: 200,
    msg: 'success',
    success: true,
    data: [
      {
        fileName: '验收报告.pdf',
        fileId: '1',
        fileIcon: null,
        size: 34816,
        sizeStr: '34 KB',
        fileType: 'pdf',
        parserUrl: 'https://lz.qaiu.top/v2/redirectUrl/ye/MOCK_REPORT',
        extParameters: null,
      },
      {
        fileName: '演示视频.mp4',
        fileId: '2',
        size: 12390,
        sizeStr: '12 KB',
        fileType: 'mp4',
        parserUrl: 'https://lz.qaiu.top/v2/redirectUrl/ye/MOCK_VIDEO',
      },
    ],
    timestamp: NOW,
  });

  it('maps non-empty file arrays to a folder record', () => {
    const folderShare = 'https://www.123pan.com/s/iaKtVv-6OECd.html';
    const rec = parseFolderListJson(folderPayload(), ORIGIN, folderShare, 'DcGe', NOW + 5);
    expect(rec).not.toBeNull();
    expect(rec).toMatchObject({
      key: makeParseKey(folderShare, 'DcGe'),
      shareUrl: folderShare,
      pwd: 'DcGe',
      parserOrigin: ORIGIN,
      status: 'folder',
      updatedAt: NOW + 5,
    });
    expect(rec!.directLink).toBeUndefined();
    expect(rec!.files).toHaveLength(2);
    expect(rec!.files![0]).toEqual({
      fileName: '验收报告.pdf',
      size: 34816,
      sizeStr: '34 KB',
      fileType: 'pdf',
      parserUrl: 'https://lz.qaiu.top/v2/redirectUrl/ye/MOCK_REPORT',
    });
    expect(rec!.files![1]).toEqual({
      fileName: '演示视频.mp4',
      size: 12390,
      sizeStr: '12 KB',
      fileType: 'mp4',
      parserUrl: 'https://lz.qaiu.top/v2/redirectUrl/ye/MOCK_VIDEO',
    });
    expect(rec!.files![0].directLink).toBeUndefined();
    expect(rec!.files![0].error).toBeUndefined();
  });

  it('returns null for failures, empty or non-array data and garbage payloads', () => {
    const cases: unknown[] = [
      { code: 500, msg: '该分享不是文件夹', success: false, data: null },
      { code: 200, success: true, data: [] },
      { code: 200, success: true, data: {} },
      { code: 200, success: true, data: 'nope' },
      { code: 200, success: true, data: null },
      { success: false, data: [{ fileName: 'a.txt' }] },
      { code: 500, success: false, data: [{ fileName: 'a.txt' }] },
      { success: true, data: [null, 'x', 1] },
      null,
      undefined,
      'oops',
      [],
    ];
    for (const payload of cases) {
      expect(parseFolderListJson(payload, ORIGIN, SHARE, '', NOW), JSON.stringify(payload)).toBeNull();
    }
  });

  it('accepts code===200 without success and keeps items with missing optional fields', () => {
    const rec = parseFolderListJson(
      { code: 200, data: [{ fileName: 'only-name.txt' }, { name: 'fallback-name', size: '512' }] },
      ORIGIN,
      SHARE,
      '',
      NOW,
    );
    expect(rec).not.toBeNull();
    expect(rec!.status).toBe('folder');
    expect(rec!.files).toEqual([
      { fileName: 'only-name.txt' },
      { fileName: 'fallback-name', size: 512 },
    ]);
    expect(rec!.updatedAt).toBe(NOW);
  });
});

describe('parseFileDownInfoJson', () => {
  it('maps downloadUrl/fileName/flags and never exposes download headers', () => {
    const result = parseFileDownInfoJson({
      code: 200,
      msg: 'success',
      success: true,
      data: {
        downloadUrl: 'https://dl.example.com/acceptance-report.pdf?token=MOCK_REPORT',
        fileName: '验收报告.pdf',
        needDownloader: false,
        downloadHeaders: { 'X-Mock-Header': 'must-not-be-stored', Cookie: 'session=secret' },
        curlCommand: 'curl -H "X-Mock-Header: must-not-be-stored" https://dl.example.com/x',
      },
    });
    expect(result).toEqual({
      directLink: 'https://dl.example.com/acceptance-report.pdf?token=MOCK_REPORT',
      fileName: '验收报告.pdf',
      needDownloader: false,
      hasDownloadHeaders: true,
    });
    expect('downloadHeaders' in result).toBe(false);
    expect('curlCommand' in result).toBe(false);
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('downloadHeaders');
    expect(serialized).not.toContain('must-not-be-stored');
    expect(serialized).not.toContain('X-Mock-Header');
    expect(serialized).not.toContain('session=secret');
  });

  it('reports hasDownloadHeaders correctly for empty/missing/non-object headers', () => {
    const base = { code: 200, success: true };
    expect(
      parseFileDownInfoJson({
        ...base,
        data: { downloadUrl: 'https://dl.example.com/a', downloadHeaders: {} },
      }).hasDownloadHeaders,
    ).toBe(false);
    expect(
      parseFileDownInfoJson({ ...base, data: { downloadUrl: 'https://dl.example.com/a' } })
        .hasDownloadHeaders,
    ).toBe(false);
    expect(
      parseFileDownInfoJson({
        ...base,
        data: { downloadUrl: 'https://dl.example.com/a', downloadHeaders: null, needDownloader: true },
      }),
    ).toEqual({
      directLink: 'https://dl.example.com/a',
      needDownloader: true,
      hasDownloadHeaders: false,
    });
    expect(
      parseFileDownInfoJson({
        ...base,
        data: { downloadUrl: 'https://dl.example.com/a', downloadHeaders: ['x', 'y'] },
      }).hasDownloadHeaders,
    ).toBe(false);
  });

  it('returns only a message for failed envelopes, invalid links or garbage', () => {
    const failed = parseFileDownInfoJson({
      code: 500,
      msg: '下载参数解码失败: invalid',
      success: false,
      data: null,
    });
    expect(failed).toEqual({ message: '下载参数解码失败: invalid' });
    expect('directLink' in failed).toBe(false);
    expect('hasDownloadHeaders' in failed).toBe(false);

    const invalid = parseFileDownInfoJson({
      code: 200,
      success: true,
      data: { downloadUrl: 'ftp://dl.example.com/a', fileName: 'a.bin', downloadHeaders: { A: '1' } },
    });
    expect(invalid.directLink).toBeUndefined();
    expect(invalid.fileName).toBe('a.bin');
    expect(invalid.hasDownloadHeaders).toBe(true);
    expect(invalid.message).toBe('解析服务未返回有效的下载地址。');

    const empty = parseFileDownInfoJson({ success: true, msg: 'success', data: null });
    expect(empty).toEqual({ message: '解析服务未返回文件下载信息。' });

    expect(parseFileDownInfoJson(null)).toEqual({ message: '解析服务返回了异常数据，请稍后重试。' });
    expect(parseFileDownInfoJson('oops')).toEqual({ message: '解析服务返回了异常数据，请稍后重试。' });

    const longMsg = '下载失败'.repeat(300);
    const truncated = parseFileDownInfoJson({ code: 500, success: false, msg: longMsg, data: null });
    expect(truncated.message).toHaveLength(500);
    expect(truncated.message).toBe(longMsg.slice(0, 500));
  });
});

describe('parseStatisticsJson', () => {
  it('unwraps the JsonResult envelope and keeps only parserTotal/total', () => {
    expect(
      parseStatisticsJson({
        code: 200,
        msg: 'success',
        success: true,
        count: 0,
        data: { parserTotal: 1024, cacheTotal: 2048, total: 3072 },
        timestamp: NOW,
      }),
    ).toEqual({ parserTotal: 1024, total: 3072 });
  });

  it('accepts bare objects and partial numeric strings', () => {
    expect(parseStatisticsJson({ parserTotal: 5, cacheTotal: 7, total: 9 })).toEqual({
      parserTotal: 5,
      total: 9,
    });
    expect(parseStatisticsJson({ parserTotal: '7' })).toEqual({ parserTotal: 7 });
    expect(parseStatisticsJson({ data: { total: 12 } })).toEqual({ total: 12 });
  });

  it('returns null for failures and payloads without numbers', () => {
    for (const payload of [
      null,
      undefined,
      'oops',
      [],
      {},
      { code: 500, success: false, msg: 'failed', data: null },
      { success: false, data: { parserTotal: 1, total: 2 } },
      { code: 200, success: true, data: { cacheTotal: 9 } },
      { code: 200, success: true, data: null },
      { parserTotal: 'n/a', total: null },
    ]) {
      expect(parseStatisticsJson(payload), JSON.stringify(payload)).toBeNull();
    }
  });
});

describe('isRecordExpired', () => {
  it('compares expiration (ms) against the local clock', () => {
    expect(isRecordExpired({ expiration: 1000, updatedAt: 0 }, 999)).toBe(false);
    expect(isRecordExpired({ expiration: 1000, updatedAt: 0 }, 1000)).toBe(true);
    expect(isRecordExpired({ expiration: 1000, updatedAt: 0 }, 1001)).toBe(true);
    expect(isRecordExpired({ expiration: 4102444800000, updatedAt: 0 }, NOW)).toBe(false);
    expect(isRecordExpired({ expiration: 1000, updatedAt: 0 })).toBe(true);
  });

  it('treats missing or invalid expiration as not expired', () => {
    expect(isRecordExpired({ updatedAt: 0 }, 0)).toBe(false);
    expect(isRecordExpired({ expiration: undefined, updatedAt: 0 }, NOW)).toBe(false);
    expect(isRecordExpired({ expiration: 0, updatedAt: 0 }, NOW)).toBe(false);
    expect(isRecordExpired({ expiration: -1, updatedAt: 0 }, NOW)).toBe(false);
    expect(isRecordExpired({ expiration: Number.NaN, updatedAt: 0 }, NOW)).toBe(false);
    expect(isRecordExpired({ expiration: Number.POSITIVE_INFINITY, updatedAt: 0 }, NOW)).toBe(false);
    expect(isRecordExpired({ expiration: 4102444800000, updatedAt: 0 }, NOW + 1000)).toBe(false);
  });
});
