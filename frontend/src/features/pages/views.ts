import { type PageSummary } from '@/api-client/model';
import { addDays } from '@/lib/utils/zoned';

import { KIND_LABEL, STATUSES, untitled } from './api';

// Pure helpers behind the workspace home (database views), the journal calendar and quick find.

/** Board columns: the three statuses, then pages without one. */
export const BOARD_COLUMNS = ['active', 'on_hold', 'done', 'none'] as const;
export type StatusColumn = (typeof BOARD_COLUMNS)[number];

export const statusColumn = (page: Pick<PageSummary, 'status'>): StatusColumn =>
  (STATUSES as readonly string[]).includes(page.status ?? '') ? (page.status as StatusColumn) : 'none';

export interface PageFilter {
  kinds: string[];
  statuses: StatusColumn[];
  /** A page matches when it has any of these tags. */
  tags: string[];
}

export const EMPTY_FILTER: PageFilter = { kinds: [], statuses: [], tags: [] };

export const isFiltering = (filter: PageFilter) => filter.kinds.length > 0 || filter.statuses.length > 0 || filter.tags.length > 0;

/** An empty list in a filter means "any". */
export function filterPages<T extends PageSummary>(pages: T[], filter: PageFilter): T[] {
  return pages.filter(
    page =>
      (!filter.kinds.length || filter.kinds.includes(page.kind)) &&
      (!filter.statuses.length || filter.statuses.includes(statusColumn(page))) &&
      (!filter.tags.length || page.tags.some(tag => filter.tags.includes(tag))),
  );
}

/** Every tag in use, in Korean collation order. */
export function collectTags(pages: Pick<PageSummary, 'tags'>[]): string[] {
  return [...new Set(pages.flatMap(page => page.tags))].sort((a, b) => a.localeCompare(b, 'ko'));
}

export type SortKey = 'title' | 'kind' | 'status' | 'record_date' | 'tags' | 'updated_at';
export interface SortState {
  key: SortKey;
  dir: 'asc' | 'desc';
}

export const DEFAULT_SORT: SortState = { key: 'updated_at', dir: 'desc' };

/** The next sort after clicking a column header: same column flips, a new one starts at its natural direction. */
export function nextSort(current: SortState, key: SortKey): SortState {
  if (current.key === key) return { key, dir: current.dir === 'asc' ? 'desc' : 'asc' };
  return { key, dir: key === 'updated_at' || key === 'record_date' ? 'desc' : 'asc' };
}

function sortValue(page: PageSummary, key: SortKey): string | number | null {
  switch (key) {
    case 'title':
      return untitled(page);
    case 'kind':
      return KIND_LABEL[page.kind] ?? page.kind;
    case 'status': {
      const at = (STATUSES as readonly string[]).indexOf(page.status ?? '');
      return at < 0 ? null : at;
    }
    case 'record_date':
      return page.record_date;
    case 'tags':
      return page.tags.length ? [...page.tags].sort((a, b) => a.localeCompare(b, 'ko')).join(',') : null;
    case 'updated_at':
      return Date.parse(page.updated_at);
  }
}

/** Sorted copy. Empty values go last in either direction; ties fall back to the most recently edited. */
export function sortPages<T extends PageSummary>(pages: T[], sort: SortState): T[] {
  const sign = sort.dir === 'asc' ? 1 : -1;
  return [...pages].sort((a, b) => {
    const va = sortValue(a, sort.key);
    const vb = sortValue(b, sort.key);
    if (va !== vb) {
      if (va === null) return 1;
      if (vb === null) return -1;
      const cmp = typeof va === 'number' && typeof vb === 'number' ? va - vb : String(va).localeCompare(String(vb), 'ko');
      if (cmp) return cmp * sign;
    }
    return Date.parse(b.updated_at) - Date.parse(a.updated_at) || b.id - a.id;
  });
}

/** Pages per board column, keeping the given order inside each column. */
export function groupByStatus<T extends PageSummary>(pages: T[], override: Record<number, StatusColumn> = {}): Record<StatusColumn, T[]> {
  const groups: Record<StatusColumn, T[]> = { active: [], on_hold: [], done: [], none: [] };
  for (const page of pages) groups[override[page.id] ?? statusColumn(page)].push(page);
  return groups;
}

/** A followed page (active or on hold) untouched this many days is called out on the review list. */
export const STALE_DAYS = 14;

export interface ReviewItem<T> {
  page: T;
  /** Whole days since the last edit. */
  idleDays: number;
  /** Not edited for STALE_DAYS or more. */
  stale: boolean;
}

/**
 * Pages still being followed (status active or on hold), together and longest untouched first, with one staleness rule
 * for both. Journals are dated records, not work to follow up, so they are left out.
 */
export function reviewQueue<T extends PageSummary>(pages: T[], now: number): ReviewItem<T>[] {
  return pages
    .filter(page => page.kind !== 'journal' && (page.status === 'active' || page.status === 'on_hold'))
    .map(page => {
      const idleDays = Math.max(0, Math.floor((now - Date.parse(page.updated_at)) / 86_400_000));
      return { page, idleDays, stale: idleDays >= STALE_DAYS };
    })
    .sort((a, b) => b.idleDays - a.idleDays || a.page.id - b.page.id);
}

/** While the open page's index is being built, its status is re-read this often (ms); otherwise never. */
export const INDEX_POLL_MS = 3000;
export const indexPollInterval = (page: Pick<PageSummary, 'index_status' | 'sharing_enabled'> | undefined): number | false =>
  page?.sharing_enabled && (page.index_status === 'pending' || page.index_status === 'processing') ? INDEX_POLL_MS : false;

/** The most recently edited pages first. */
export function recentlyEdited<T extends PageSummary>(pages: T[], limit: number): T[] {
  return sortPages(pages, DEFAULT_SORT).slice(0, limit);
}

/** The [from, to) date range a month grid shows, for the list API's date_from/date_to. */
export function gridRange(weeks: string[][]): { date_from: string; date_to: string } {
  const last = weeks[weeks.length - 1];
  return { date_from: weeks[0][0], date_to: addDays(last[last.length - 1], 1) };
}

/** Journals by their record date. If a date somehow has more than one, the most recently edited wins. */
export function journalsByDay<T extends PageSummary>(pages: T[]): Map<string, T> {
  const days = new Map<string, T>();
  for (const page of recentlyEdited(pages, pages.length)) {
    if (page.kind === 'journal' && page.record_date && !days.has(page.record_date)) days.set(page.record_date, page);
  }
  return days;
}

/** A journal's own title, or null when it still has the default (its date) or none. */
export function journalTitle(page: Pick<PageSummary, 'title' | 'record_date'>): string | null {
  const title = page.title.trim();
  return title && title !== page.record_date ? title : null;
}

export interface TextPart {
  text: string;
  match: boolean;
}

/** Splits text around every case-insensitive occurrence of term, for <mark> highlighting. */
export function highlightParts(text: string, term: string): TextPart[] {
  const needle = term.trim().toLowerCase();
  if (!needle || !text) return text ? [{ text, match: false }] : [];
  const haystack = text.toLowerCase();
  const parts: TextPart[] = [];
  let from = 0;
  for (let at = haystack.indexOf(needle); at >= 0; at = haystack.indexOf(needle, from)) {
    if (at > from) parts.push({ text: text.slice(from, at), match: false });
    parts.push({ text: text.slice(at, at + needle.length), match: true });
    from = at + needle.length;
  }
  if (from < text.length) parts.push({ text: text.slice(from), match: false });
  return parts;
}
