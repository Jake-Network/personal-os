import { describe, expect, it } from 'vitest';

import { filterSlashItems, SLASH_ITEMS } from './slash-items';

const ALL = {
  uploadImage: async () => ({ attachmentId: 1 }),
  searchPages: async () => [],
  createSubpage: async () => ({ table: 'pages', id: 1, label: '' }),
};
const labels = (query: string, callbacks = ALL) => filterSlashItems(SLASH_ITEMS, query, callbacks).map(item => item.label);

describe('슬래시 메뉴 검색', () => {
  it('빈 검색어는 모든 블록을 메뉴 순서대로 보여준다', () => {
    expect(labels('')).toEqual(SLASH_ITEMS.map(item => item.label));
    expect(labels('')).toHaveLength(16);
  });

  it.each([
    ['문단', '문단'],
    ['text', '문단'],
    ['h1', '제목 1'],
    ['제목2', '제목 2'],
    ['bullet', '글머리 기호 목록'],
    ['글머리', '글머리 기호 목록'],
    ['numbered', '번호 매기기 목록'],
    ['번호', '번호 매기기 목록'],
    ['todo', '할 일 목록'],
    ['할일', '할 일 목록'],
    ['toggle', '토글 목록'],
    ['quote', '인용'],
    ['divider', '구분선'],
    ['code', '코드'],
    ['callout', '콜아웃'],
    ['table', '표'],
    ['image', '이미지'],
    ['page', '하위 페이지'],
    ['mention', '페이지 링크'],
    ['TODO', '할 일 목록'],
  ])('%s 로 찾으면 %s 가 맨 위에 온다', (query, label) => {
    expect(labels(query)[0]).toBe(label);
  });

  it('한글 조합 중인 검색어(초성, 받침 전)도 찾는다', () => {
    expect(labels('ㅋ').slice(0, 2)).toEqual(['콜아웃', '코드']);
    expect(labels('제ㅁ')).toEqual(['제목 1', '제목 2', '제목 3']);
    // 코 may still become 콜: both stay until the syllable is finished.
    expect(labels('코')).toEqual(['콜아웃', '코드']);
    expect(labels('코드')).toEqual(['코드']);
    expect(labels('ㄱㅁㄹㄱ')).toEqual(['글머리 기호 목록']);
  });

  it('제목 검색은 제목 세 개만 남긴다', () => {
    expect(labels('제목')).toEqual(['제목 1', '제목 2', '제목 3']);
  });

  it('없는 블록은 빈 목록이다', () => {
    expect(labels('없는블록')).toEqual([]);
  });

  it('필요한 기능을 넘겨받지 않은 항목은 숨긴다', () => {
    expect(labels('', {} as typeof ALL)).not.toEqual(expect.arrayContaining(['이미지']));
    expect(labels('', {} as typeof ALL)).toHaveLength(13);
  });
});
