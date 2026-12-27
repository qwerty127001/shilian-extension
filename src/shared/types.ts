/** Shared data contracts for the background worker, scanner and React UI. */

export type ResourceKind =
  | 'image'
  | 'video'
  | 'audio'
  | 'stream'
  | 'style'
  | 'script'
  | 'font'
  | 'document'
  | 'api'
  | 'archive'
  | 'other';

export type ResourceSource = 'network' | 'dom' | 'css' | 'script' | 'link';

export interface ResourceItem {
  /** Stable hash of the normalized URL without its fragment. */
  id: string;
  url: string;
  kind: ResourceKind;
  /** Human-friendly file name derived from the URL or a DOM hint. */
  name: string;
  /** Optional alt / title / download hint from the page. */
  label?: string;
  sources: ResourceSource[];
  /** Human readable detail, e.g. `img`, `CSS 背景`, `network`. */
  via?: string;
  requestType?: string;
  status?: number;
  mime?: string;
  size?: number;
  fromCache?: boolean;
  firstSeen: number;
  lastSeen: number;
  frameUrl?: string;
  protocol?: string;
}

/** Resource found statically in a frame (DOM, inline CSS, inline data, file links). */
export interface RawDomResource {
  url: string;
  kind: ResourceKind;
  label?: string;
  via?: string;
  source: Extract<ResourceSource, 'dom' | 'css' | 'script' | 'link'>;
}

export type NetdiskTone =
  | 'amber'
  | 'sky'
  | 'violet'
  | 'rose'
  | 'teal'
  | 'green'
  | 'slate'
  | 'orange';

/** A supported cloud-drive / music share link discovered on a page. */
export interface NetdiskCandidate {
  /** Stable hash of the normalized share URL, independent of password. */
  id: string;
  /** Canonical share URL with password query parameters moved into `pwd`. */
  url: string;
  pwd: string;
  /** Stable parser/provider id, e.g. `quark`, `lanzou`, `pan123`. */
  provider: string;
  providerName: string;
  /** Short 1-4 glyph mark shown in the provider tile. */
  badge: string;
  tone: NetdiskTone;
  foundBy: 'anchor' | 'text' | 'attribute';
  title?: string;
  frameUrl?: string;
}

/** Candidate produced by the in-page scanner before the background assigns an id. */
export type RawNetdiskCandidate = Omit<NetdiskCandidate, 'id'>;

export interface FrameScanResult {
  pageUrl: string;
  title: string;
  scannedAt: number;
  resources: RawDomResource[];
  netdisks: RawNetdiskCandidate[];
  /** Number of elements skipped by the computed-style budget (diagnostics only). */
  skippedComputed?: number;
}

export interface FolderFile {
  fileName: string;
  size?: number;
  sizeStr?: string;
  fileType?: string;
  /** Parser-side redirect / download endpoint returned by the folder-list API. */
  parserUrl?: string;
  /** Resolved true direct link (or an already-direct parserUrl). */
  directLink?: string;
  needDownloader?: boolean;
  /** True when the parser says a special request header is needed; never store header values. */
  hasDownloadHeaders?: boolean;
  error?: string;
  resolvedAt?: number;
}

/** Result of parsing one share URL with a specific password. Stored in session storage. */
export interface ParseRecord {
  /** hash(`${url}\n${pwd}`) — see `makeParseKey`. */
  key: string;
  shareUrl: string;
  pwd: string;
  parserOrigin: string;
  status: 'success' | 'folder' | 'error';
  directLink?: string;
  fileName?: string;
  size?: number;
  sizeStr?: string;
  /** Server-provided expiry text (no timezone) for display when `expiration` is absent. */
  expires?: string;
  /** Epoch milliseconds. */
  expiration?: number;
  cacheHit?: boolean;
  shareKey?: string;
  /** Single-file result: parser says a special downloader/headers are needed. */
  needDownloader?: boolean;
  /** Single-file result: parser returned non-empty downloadHeaders (values are never stored). */
  hasDownloadHeaders?: boolean;
  message?: string;
  hint?: string;
  files?: FolderFile[];
  updatedAt: number;
}

export interface ParserTestResult {
  ok: boolean;
  origin: string;
  message: string;
  parserTotal?: number;
  total?: number;
  latencyMs?: number;
}

export interface TabStateInternal {
  tabId: number;
  pageUrl: string;
  title: string;
  favIconUrl?: string;
  items: Record<string, ResourceItem>;
  netdisk: NetdiskCandidate[];
  scannedAt?: number;
  createdAt: number;
  revision: number;
}

export interface TabSnapshot {
  tabId: number;
  pageUrl: string;
  title: string;
  favIconUrl?: string;
  resources: ResourceItem[];
  netdisk: NetdiskCandidate[];
  parseResults: Record<string, ParseRecord>;
  scannedAt?: number;
  scanInProgress?: boolean;
  scanError?: string;
  revision: number;
  createdAt: number;
}

export interface Settings {
  parserMode: 'public' | 'custom';
  customParserOrigin: string;
  autoScan: boolean;
}

export interface OpenTabInfo {
  tabId: number;
  title: string;
  url: string;
  favIconUrl?: string;
  active?: boolean;
}

export interface DownloadItemInput {
  url: string;
  fileName?: string;
}

export interface DownloadResult {
  ok: boolean;
  id?: number;
  error?: string;
}

/** chrome.runtime.sendMessage request union. Every response is RpcResponse<T>. */
export type RpcRequest =
  | { type: 'GET_TAB_SNAPSHOT'; tabId: number }
  | { type: 'GET_OPEN_TABS' }
  | { type: 'RESCAN_TAB'; tabId: number }
  | { type: 'RESET_TAB'; tabId: number }
  | { type: 'PARSE_SHARE'; url: string; pwd?: string }
  | { type: 'RESOLVE_FOLDER_FILE'; key: string; fileIndex: number }
  | { type: 'TEST_PARSER'; origin?: string }
  | { type: 'DOWNLOAD_ITEMS'; items: DownloadItemInput[]; saveAs?: boolean }
  | { type: 'OPEN_URL'; url: string };

export interface RpcSuccess<T = unknown> {
  ok: true;
  data: T;
}

export interface RpcFailure {
  ok: false;
  error: string;
}

export type RpcResponse<T = unknown> = RpcSuccess<T> | RpcFailure;

/** Messages sent from the background worker to subscribed UI ports. */
export type BackgroundEvent =
  | { type: 'TAB_CHANGED'; tabId: number; revision: number; urgent?: boolean }
  | { type: 'TABS_CHANGED' }
  | { type: 'PARSE_CHANGED'; key?: string };

/** Message sent from a UI port to the background worker. */
export type PortClientMessage = { type: 'WATCH'; tabId: number | null };

export type PageView = 'resources' | 'parser' | 'settings';
