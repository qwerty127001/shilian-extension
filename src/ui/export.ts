import { RESOURCE_KIND_LABELS, RESOURCE_SOURCE_LABELS } from '../shared/constants';
import type { ResourceItem } from '../shared/types';

export type ExportFormat = 'json' | 'csv' | 'txt';

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

function fileStamp(date = new Date()): string {
  return [
    date.getFullYear(),
    pad(date.getMonth() + 1),
    pad(date.getDate()),
    '-',
    pad(date.getHours()),
    pad(date.getMinutes()),
    pad(date.getSeconds()),
  ].join('');
}

function csvCell(value: unknown): string {
  let text = value == null ? '' : String(value);
  // Keep spreadsheet software from evaluating a page-supplied string as a formula.
  if (/^[=+\-@]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

export function resourcesToCsv(resources: ResourceItem[]): string {
  const header = ['名称', 'URL', '类型', '大小(Byte)', '来源', 'MIME', '状态', '首次发现'];
  const rows = resources.map((item) => [
    item.name,
    item.url,
    RESOURCE_KIND_LABELS[item.kind] ?? item.kind,
    typeof item.size === 'number' && Number.isFinite(item.size) ? item.size : '',
    (item.sources ?? []).map((source) => RESOURCE_SOURCE_LABELS[source] ?? source).join(' / '),
    item.mime ?? '',
    item.status ?? '',
    Number.isFinite(item.firstSeen) ? new Date(item.firstSeen).toISOString() : '',
  ]);
  return `\uFEFF${[header, ...rows].map((row) => row.map(csvCell).join(',')).join('\r\n')}\r\n`;
}

export function resourcesToJson(resources: ResourceItem[]): string {
  return JSON.stringify(resources, null, 2);
}

export function resourcesToTxt(resources: ResourceItem[]): string {
  return `${resources.map((item) => item.url).join('\n')}\n`;
}

export interface ExportedFile {
  filename: string;
  mime: string;
  content: string;
}

export function buildResourceExport(resources: ResourceItem[], format: ExportFormat): ExportedFile {
  const stamp = fileStamp();
  if (format === 'csv') {
    return {
      filename: `shilian-resources-${stamp}.csv`,
      mime: 'text/csv;charset=utf-8',
      content: resourcesToCsv(resources),
    };
  }
  if (format === 'txt') {
    return {
      filename: `shilian-resources-${stamp}.txt`,
      mime: 'text/plain;charset=utf-8',
      content: resourcesToTxt(resources),
    };
  }
  return {
    filename: `shilian-resources-${stamp}.json`,
    mime: 'application/json;charset=utf-8',
    content: resourcesToJson(resources),
  };
}

/** Trigger a local browser download using Blob + a temporary anchor. */
export function downloadResourceExport(resources: ResourceItem[], format: ExportFormat): ExportedFile {
  const file = buildResourceExport(resources, format);
  const blob = new Blob([file.content], { type: file.mime });
  const blobUrl = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = blobUrl;
  anchor.download = file.filename;
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(blobUrl), 1200);
  return file;
}
