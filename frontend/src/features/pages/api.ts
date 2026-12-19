import { type QueryClient } from '@tanstack/react-query';

import { ApiError, errorMessage } from '@/api-client/api-error';
import {
  getGetPageQueryKey,
  getGetPageTreeQueryKey,
  getListPageBacklinksQueryKey,
  getListPageRevisionsQueryKey,
  getListPagesQueryKey,
  getListTrashedPagesQueryKey,
} from '@/api-client/generated/pages/pages';
import { type PageSummary } from '@/api-client/model';

/** A fresh idempotency key for one write. Retrying the same write reuses it; a different write gets a new one. */
export const newRequestId = () => `page-${crypto.randomUUID()}`;

export const attachmentUrl = (attachmentId: number) => `/api/pages/attachments/${attachmentId}/content`;
export const exportUrl = (pageId: number) => `/api/pages/${pageId}/export`;
export const pageHref = (pageId: number) => `/reflect/notes/${pageId}`;

export const KIND_LABEL: Record<string, string> = {
  note: '노트',
  journal: '일기',
  project_log: '프로젝트 로그',
  review: '회고',
  meeting: '회의록',
};
export const KINDS = ['note', 'journal', 'project_log', 'review', 'meeting'] as const;

export const STATUS_LABEL: Record<string, string> = { active: '진행 중', on_hold: '보류', done: '완료' };
export const STATUSES = ['active', 'on_hold', 'done'] as const;

export const untitled = (page: Pick<PageSummary, 'title' | 'kind'>) => page.title || (page.kind === 'journal' ? '일기' : '제목 없음');

const CODE_MESSAGE: Record<string, string> = {
  version_conflict: '다른 곳에서 먼저 수정했습니다.',
  page_in_trash: '휴지통에 있는 페이지입니다.',
  journal_exists: '그 날짜의 일기가 이미 있습니다.',
  request_id_reused: '같은 요청이 다른 내용으로 다시 전송되었습니다.',
  page_not_in_trash: '휴지통에 있는 페이지만 영구 삭제할 수 있습니다.',
  subtree_not_in_trash: '하위 페이지가 아직 휴지통 밖에 있습니다.',
  concurrent_write: '동시에 다른 변경이 있었습니다. 다시 시도하세요.',
};

const INVALID_MESSAGE: Record<string, string> = {
  content_too_large: '본문이 너무 큽니다(최대 2MB).',
  attachment_not_found: '이 페이지에 없는 이미지가 들어 있습니다.',
  attachment_too_large: '이미지가 너무 큽니다(최대 10MB).',
  attachment_type_not_allowed: 'PNG·JPEG·GIF·WebP 이미지만 올릴 수 있습니다.',
  cannot_move_into_own_subtree: '자기 하위 페이지 안으로는 옮길 수 없습니다.',
  invalid_tag: '태그는 1~40자여야 합니다.',
  linked_record_not_found: '연결할 항목을 찾을 수 없습니다.',
};

/** Korean text for a page API failure, keeping the server's reason where it has one. */
export function pageErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code && CODE_MESSAGE[error.code]) return CODE_MESSAGE[error.code];
    if (error.status === 422) {
      const key = Object.keys(INVALID_MESSAGE).find(k => error.message.includes(k));
      if (key) return INVALID_MESSAGE[key];
      if (/^content_/.test(error.message)) return '저장할 수 없는 내용이 있습니다.';
    }
    if (error.status === 404) return '페이지를 찾을 수 없습니다.';
  }
  return errorMessage(error);
}

export const isConflict = (error: unknown) => error instanceof ApiError && error.status === 409 && error.code === 'version_conflict';
/** No response at all: the write may or may not have landed, so it is retried with the same request ID. */
export const isUnreachable = (error: unknown) => error instanceof ApiError && (error.status === 0 || error.status >= 502);

/** The server refused the write (4xx) and did not apply it, so corrected fields may be sent as a new request. */
export const isRejected = (error: unknown) => error instanceof ApiError && error.status >= 400 && error.status < 500;

/** The purge confirmation: what goes, and the choice to delete the consultation evidence that cited it too. */
export const PURGE_CONFIRM = {
  title: '영구 삭제할까요?',
  description: '이 페이지와 함께 휴지통에 들어간 하위 페이지, 수정 기록, 이미지가 지워지며 되돌릴 수 없습니다. 이 페이지를 근거로 쓴 과거 상담 답변은 다시 전송되지 않습니다.',
  confirmLabel: '영구 삭제',
  destructive: true,
  option: {
    label: '상담에 남은 근거도 삭제',
    description: '이 페이지를 인용한 과거 상담의 근거 발췌와 분석 결과를 지웁니다. 질문과 답변 텍스트는 남습니다.',
  },
} as const;

/** Everything that lists pages: the tree, trash, search, backlinks. */
export function invalidatePageLists(queryClient: QueryClient) {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: getGetPageTreeQueryKey() }),
    queryClient.invalidateQueries({ queryKey: getListTrashedPagesQueryKey() }),
    queryClient.invalidateQueries({ queryKey: [getListPagesQueryKey()[0]] }),
    queryClient.invalidateQueries({ queryKey: ['/api/pages/references'] }),
    queryClient.invalidateQueries({
      predicate: q => typeof q.queryKey[0] === 'string' && /^\/api\/pages\/\d+\/backlinks$/.test(q.queryKey[0]),
    }),
  ]);
}

export function invalidatePage(queryClient: QueryClient, pageId: number) {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: getGetPageQueryKey(pageId) }),
    queryClient.invalidateQueries({ queryKey: getListPageRevisionsQueryKey(pageId) }),
    queryClient.invalidateQueries({ queryKey: getListPageBacklinksQueryKey(pageId) }),
  ]);
}
