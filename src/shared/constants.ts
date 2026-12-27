import type { ResourceKind, Settings } from './types';

export const APP_NAME = '拾链';
export const APP_NAME_EN = 'LINKHOUND';
export const APP_VERSION = '1.0.0';

export const PUBLIC_PARSER_ORIGIN = 'https://lz.qaiu.top';
export const PUBLIC_PARSER_FALLBACK_ORIGIN = 'https://lz0.qaiu.top';
export const PROVIDER_GITHUB_URL = 'https://github.com/qaiu/netdisk-fast-download';
export const PROVIDER_GITHUB_LABEL = 'qaiu/netdisk-fast-download';

export const DEFAULT_SETTINGS: Settings = {
  parserMode: 'public',
  customParserOrigin: 'http://127.0.0.1:6401',
  autoScan: true,
};

export const MAX_RESOURCES_PER_TAB = 2500;
export const MAX_NETDISK_PER_TAB = 200;
export const MAX_PARSE_RECORDS = 60;
export const MAX_URL_LENGTH = 8192;
export const PARSE_TIMEOUT_MS = 45_000;
export const TEST_TIMEOUT_MS = 10_000;
/** Minimum spacing between share-parse requests to be polite to public instances. */
export const PARSER_MIN_INTERVAL_MS = 900;

export const RESOURCE_KIND_ORDER: ResourceKind[] = [
  'image',
  'video',
  'audio',
  'stream',
  'style',
  'script',
  'font',
  'document',
  'api',
  'archive',
  'other',
];

export const RESOURCE_KIND_LABELS: Record<ResourceKind, string> = {
  image: '图片',
  video: '视频',
  audio: '音频',
  stream: '流媒体',
  style: '样式',
  script: '脚本',
  font: '字体',
  document: '文档',
  api: '接口',
  archive: '压缩包',
  other: '其他',
};

export const RESOURCE_SOURCE_LABELS = {
  network: '网络',
  dom: 'DOM',
  css: 'CSS',
  script: '脚本',
  link: '链接',
} as const;
