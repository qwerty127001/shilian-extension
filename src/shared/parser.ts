/**
 * Pure helpers for building parser-service URLs and turning the upstream
 * netdisk-fast-download JSON responses into ParseRecord values. No network or
 * DOM access here; the background worker performs the actual fetches.
 */
import type { FolderFile, ParseRecord, Settings } from './types';
import { PUBLIC_PARSER_ORIGIN } from './constants';
import { makeParseKey } from './netdisk';
import { isDirectHttpUrl } from './url';

// Convenience re-export: the UI imports makeParseKey from this module too.
export { makeParseKey } from './netdisk';

type Dict = Record<string, unknown>;

const PARSER_ORIGIN_ERROR = '请输入有效的 http(s) 解析服务地址';
const MAX_MESSAGE_LENGTH = 500;
const DEFAULT_ERROR_HINT = '解析失败，可稍后重试或切换解析节点。';

/* ------------------------------------------------------------------ */
/* origin + URL builders                                               */
/* ------------------------------------------------------------------ */

/** Validate an http(s) parser address and return its bare origin. */
export function normalizeParserOrigin(input: string): string {
  if (typeof input !== 'string') throw new Error(PARSER_ORIGIN_ERROR);
  const text = input.trim();
  if (!text) throw new Error(PARSER_ORIGIN_ERROR);
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new Error(PARSER_ORIGIN_ERROR);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(PARSER_ORIGIN_ERROR);
  }
  return url.origin;
}

/**
 * Resolve the parser origin for the current settings. An invalid custom origin
 * falls back to the public node so callers always get a usable origin.
 */
export function resolveParserOrigin(
  settings: Pick<Settings, 'parserMode' | 'customParserOrigin'>,
): string {
  if (settings && settings.parserMode === 'custom') {
    try {
      return normalizeParserOrigin(settings.customParserOrigin);
    } catch {
      return PUBLIC_PARSER_ORIGIN;
    }
  }
  return PUBLIC_PARSER_ORIGIN;
}

function baseUrl(origin: string): string {
  return (typeof origin === 'string' ? origin.trim() : '').replace(/\/+$/, '');
}

/** `${origin}/json/parser?url=...&pwd=...` */
export function buildParserJsonUrl(origin: string, shareUrl: string, pwd?: string): string {
  const base = baseUrl(origin);
  const url = encodeURIComponent(shareUrl ?? '');
  const password = encodeURIComponent(pwd ?? '');
  return `${base}/json/parser?url=${url}&pwd=${password}`;
}

/** `${origin}/v2/getFileList?url=...&pwd=...` */
export function buildFolderListUrl(origin: string, shareUrl: string, pwd?: string): string {
  const base = baseUrl(origin);
  const url = encodeURIComponent(shareUrl ?? '');
  const password = encodeURIComponent(pwd ?? '');
  return `${base}/v2/getFileList?url=${url}&pwd=${password}`;
}

/** `${origin}/v2/statisticsInfo` */
export function buildParserTestUrl(origin: string): string {
  return `${baseUrl(origin)}/v2/statisticsInfo`;
}

/** `${origin}/v2/getFileDownInfo/{type}/{param}` */
export function buildFileDownInfoUrl(origin: string, type: string, param: string): string {
  const base = baseUrl(origin);
  return `${base}/v2/getFileDownInfo/${encodeURIComponent(type ?? '')}/${encodeURIComponent(param ?? '')}`;
}

/**
 * Parse a folder file's `parserUrl` (`/v2/redirectUrl/{type}/{param}` or
 * `/v2/getFileDownInfo/{type}/{param}`). Only URLs on the same origin as
 * `parserOrigin` are accepted. Percent-encoded type/param are decoded.
 */
export function extractFolderFileEndpoint(
  parserUrl: string,
  parserOrigin: string,
): { origin: string; type: string; param: string } | null {
  if (typeof parserUrl !== 'string' || typeof parserOrigin !== 'string') return null;
  let originUrl: URL;
  try {
    originUrl = new URL(parserOrigin.trim());
  } catch {
    return null;
  }
  if (originUrl.protocol !== 'http:' && originUrl.protocol !== 'https:') return null;
  const sameOrigin = originUrl.origin;
  const text = parserUrl.trim();
  if (!text) return null;
  let url: URL;
  try {
    url = new URL(text, sameOrigin + '/');
  } catch {
    return null;
  }
  if (url.origin !== sameOrigin) return null;
  const matched = /^\/v2\/(?:redirectUrl|getFileDownInfo)\/([^/]+)\/([^/]+)\/?$/.exec(url.pathname);
  if (!matched) return null;
  const type = safeDecode(matched[1]);
  const param = safeDecode(matched[2]);
  if (!type || !param) return null;
  return { origin: url.origin, type, param };
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/* ------------------------------------------------------------------ */
/* error hints                                                         */
/* ------------------------------------------------------------------ */

/** Turn an upstream / network error message into a short actionable hint. */
export function hintForError(message: string): string {
  const text = typeof message === 'string' ? message : '';
  const lower = text.toLowerCase();
  if (/auths\.|cookie|登录|会员|svip|vip|23018/i.test(text)) {
    return '该网盘需要登录态或会员权限：请在自建解析服务中配置对应网盘 Cookie（auths）后重试。';
  }
  if (text.includes('429') || text.includes('限流') || text.includes('频繁') || lower.includes('too many')) {
    return '解析服务限流或请求过于频繁，请稍后重试，或切换解析节点。';
  }
  if (text.includes('失效') || text.includes('不存在') || text.includes('违规')) {
    return '分享链接可能已失效、被取消或内容违规，请检查链接后重试。';
  }
  if (text.includes('未找到解析器') || text.includes('不支持') || text.includes('无法识别')) {
    return '当前解析服务暂不支持该网盘或链接，可切换解析节点或使用自建服务。';
  }
  return DEFAULT_ERROR_HINT;
}

/* ------------------------------------------------------------------ */
/* parsing helpers                                                     */
/* ------------------------------------------------------------------ */

function isRecord(value: unknown): value is Dict {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function str(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

function num(value: unknown): number | undefined {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
}

function bool(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined;
}

function resolveNow(now?: number): number {
  return typeof now === 'number' && Number.isFinite(now) ? now : Date.now();
}

function truncateMessage(text: string): string {
  return text.length > MAX_MESSAGE_LENGTH ? text.slice(0, MAX_MESSAGE_LENGTH) : text;
}

/** `success === true` or `code === 200` (numeric or numeric string). */
function isEnvelopeOk(envelope: Dict): boolean {
  return envelope.success === true || num(envelope.code) === 200;
}

function envelopeMessage(envelope: Dict): string | undefined {
  return str(envelope.msg) ?? str(envelope.message) ?? str(envelope.error);
}

/** Drop meaningless "success" messages so they are never shown as an error. */
function meaningfulMessage(raw?: string): string | undefined {
  const text = raw?.trim();
  if (!text) return undefined;
  if (/^(?:success|successful|ok|成功)[.!。]?$/i.test(text)) return undefined;
  return text;
}

function pickDirectLink(...candidates: unknown[]): string | undefined {
  for (const candidate of candidates) {
    const value = str(candidate);
    if (value && isDirectHttpUrl(value)) return value;
  }
  return undefined;
}

/** Number of own keys in a downloadHeaders object; never exposes the values. */
function headerKeyCount(headers: unknown): number {
  return isRecord(headers) ? Object.keys(headers).length : 0;
}

/** hasDownloadHeaders: either otherParam.downloadHeaders or downloadHeaders has keys. */
function detectDownloadHeaders(data: Dict): boolean {
  const otherParam = isRecord(data.otherParam) ? data.otherParam : undefined;
  const nested = otherParam && otherParam.downloadHeaders ? otherParam.downloadHeaders : undefined;
  return headerKeyCount(nested) > 0 || headerKeyCount(data.downloadHeaders) > 0;
}

/* ------------------------------------------------------------------ */
/* response parsers                                                    */
/* ------------------------------------------------------------------ */

/**
 * Parse the `/json/parser` response for a single file. Always returns a
 * ParseRecord: status 'success' only when the envelope succeeded AND a valid
 * http(s) direct link is present; everything else is status 'error' with a
 * truncated message (≤500 chars) and a hint.
 */
export function parseParserJson(
  payload: unknown,
  origin: string,
  shareUrl: string,
  pwd: string,
  now?: number,
): ParseRecord {
  const updatedAt = resolveNow(now);
  const base: ParseRecord = {
    key: makeParseKey(shareUrl, pwd),
    shareUrl,
    pwd,
    parserOrigin: origin,
    status: 'error',
    updatedAt,
  };
  if (!isRecord(payload)) {
    const message = '解析服务返回了异常数据，请稍后重试。';
    return { ...base, status: 'error', message, hint: hintForError(message) };
  }

  const envelope = payload;
  const code = num(envelope.code);
  const fail = (rawMessage: string | undefined, fallback: string): ParseRecord => {
    const chosen = meaningfulMessage(rawMessage) ?? fallback;
    const message = truncateMessage(chosen);
    return {
      ...base,
      status: 'error',
      message,
      hint: hintForError(`${message} ${code ?? ''}`),
    };
  };

  if (!isEnvelopeOk(envelope)) {
    const fallback = code !== undefined ? `解析失败（错误码 ${code}）。` : '解析失败。';
    return fail(envelopeMessage(envelope), fallback);
  }

  const data = envelope.data;
  const dataRecord = isRecord(data) ? data : undefined;
  if (!dataRecord) {
    // A bare URL string is tolerated as a direct-link payload.
    const bareLink = typeof data === 'string' ? pickDirectLink(data) : undefined;
    if (bareLink) {
      return {
        ...base,
        status: 'success',
        directLink: bareLink,
        needDownloader: false,
        hasDownloadHeaders: false,
      };
    }
    return fail(envelopeMessage(envelope), '解析服务未返回有效的直链。');
  }

  const directLink = pickDirectLink(
    dataRecord.directLink,
    dataRecord.downloadUrl,
    dataRecord.url,
    dataRecord.link,
    envelope.directLink,
    envelope.downloadUrl,
    envelope.url,
    envelope.link,
  );
  if (!directLink) {
    return fail(envelopeMessage(envelope), '解析服务未返回有效的直链。');
  }

  const fileInfo = isRecord(dataRecord.fileInfo) ? dataRecord.fileInfo : {};
  const record: ParseRecord = {
    ...base,
    status: 'success',
    directLink,
    needDownloader: dataRecord.needDownloader === true,
    hasDownloadHeaders: detectDownloadHeaders(dataRecord),
  };
  const fileName = str(fileInfo.fileName) ?? str(dataRecord.fileName) ?? str(envelope.fileName);
  const size = num(fileInfo.size) ?? num(dataRecord.size);
  const sizeStr = str(fileInfo.sizeStr) ?? str(dataRecord.sizeStr);
  const expires = str(dataRecord.expires) ?? str(envelope.expires);
  const expiration = num(dataRecord.expiration) ?? num(envelope.expiration);
  const cacheHit = bool(dataRecord.cacheHit) ?? bool(envelope.cacheHit);
  const shareKey = str(dataRecord.shareKey) ?? str(envelope.shareKey);

  if (fileName !== undefined) record.fileName = fileName;
  if (size !== undefined) record.size = size;
  if (sizeStr !== undefined) record.sizeStr = sizeStr;
  if (expires !== undefined) record.expires = expires;
  if (expiration !== undefined) record.expiration = expiration;
  if (cacheHit !== undefined) record.cacheHit = cacheHit;
  if (shareKey !== undefined) record.shareKey = shareKey;
  return record;
}

/**
 * Parse `/v2/getFileList`: returns a folder record only when the envelope
 * succeeded and `data` is a non-empty array of file objects; otherwise null.
 */
export function parseFolderListJson(
  payload: unknown,
  origin: string,
  shareUrl: string,
  pwd: string,
  now?: number,
): ParseRecord | null {
  const updatedAt = resolveNow(now);
  if (!isRecord(payload)) return null;
  if (!isEnvelopeOk(payload)) return null;
  const data = payload.data;
  if (!Array.isArray(data) || data.length === 0) return null;

  const files: FolderFile[] = [];
  for (const item of data) {
    if (!isRecord(item)) continue;
    const file: FolderFile = { fileName: str(item.fileName) ?? str(item.name) ?? '' };
    const size = num(item.size);
    const sizeStr = str(item.sizeStr);
    const fileType = str(item.fileType);
    const parserUrl = str(item.parserUrl);
    if (size !== undefined) file.size = size;
    if (sizeStr !== undefined) file.sizeStr = sizeStr;
    if (fileType !== undefined) file.fileType = fileType;
    if (parserUrl !== undefined) file.parserUrl = parserUrl;
    files.push(file);
  }
  if (files.length === 0) return null;

  return {
    key: makeParseKey(shareUrl, pwd),
    shareUrl,
    pwd,
    parserOrigin: origin,
    status: 'folder',
    files,
    updatedAt,
  };
}

/**
 * Parse `/v2/getFileDownInfo/{type}/{param}` for a folder entry. Only the
 * boolean `hasDownloadHeaders` is exposed; header names/values are never
 * copied or returned.
 */
export function parseFileDownInfoJson(payload: unknown): {
  directLink?: string;
  fileName?: string;
  needDownloader?: boolean;
  hasDownloadHeaders?: boolean;
  message?: string;
} {
  if (!isRecord(payload)) return { message: '解析服务返回了异常数据，请稍后重试。' };
  const code = num(payload.code);
  const envelopeMessageText = meaningfulMessage(envelopeMessage(payload));

  if (!isEnvelopeOk(payload)) {
    const fallback = code !== undefined ? `获取文件下载信息失败（错误码 ${code}）。` : '获取文件下载信息失败。';
    return { message: truncateMessage(envelopeMessageText ?? fallback) };
  }

  const data = isRecord(payload.data) ? payload.data : null;
  if (!data) {
    return { message: truncateMessage(envelopeMessageText ?? '解析服务未返回文件下载信息。') };
  }

  const result: {
    directLink?: string;
    fileName?: string;
    needDownloader?: boolean;
    hasDownloadHeaders?: boolean;
    message?: string;
  } = {
    needDownloader: data.needDownloader === true,
    hasDownloadHeaders: headerKeyCount(data.downloadHeaders) > 0,
  };

  const fileInfo = isRecord(data.fileInfo) ? data.fileInfo : {};
  const fileName = str(data.fileName) ?? str(fileInfo.fileName);
  if (fileName !== undefined) result.fileName = fileName;

  const directLink = pickDirectLink(data.downloadUrl, data.directLink, data.url, data.link);
  if (directLink) {
    result.directLink = directLink;
  } else {
    result.message = truncateMessage(envelopeMessageText ?? '解析服务未返回有效的下载地址。');
  }
  return result;
}

/**
 * Parse `/v2/statisticsInfo`. Accepts the JsonResult envelope with a `data`
 * object as well as a bare statistics object; returns null when nothing
 * numeric is available or the envelope explicitly failed.
 */
export function parseStatisticsJson(payload: unknown): {
  parserTotal?: number;
  total?: number;
} | null {
  if (!isRecord(payload)) return null;
  if (payload.success === false) return null;
  const source = isRecord(payload.data) ? payload.data : payload;
  const parserTotal = num(source.parserTotal);
  const total = num(source.total);
  const result: { parserTotal?: number; total?: number } = {};
  if (parserTotal !== undefined) result.parserTotal = parserTotal;
  if (total !== undefined) result.total = total;
  if (result.parserTotal === undefined && result.total === undefined) return null;
  return result;
}

/**
 * True when the record has a positive millisecond `expiration` timestamp that
 * is at or before `now`. Records without an expiration never expire locally.
 */
export function isRecordExpired(
  record: Pick<ParseRecord, 'expiration' | 'updatedAt'>,
  now?: number,
): boolean {
  if (!record) return false;
  const expiration = record.expiration;
  if (typeof expiration !== 'number' || !Number.isFinite(expiration) || expiration <= 0) {
    return false;
  }
  const current = typeof now === 'number' && Number.isFinite(now) ? now : Date.now();
  return current >= expiration;
}
