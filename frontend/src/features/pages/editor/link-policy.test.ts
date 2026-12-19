import { describe, expect, it } from 'vitest';

import { isSafeHref, readLinkInput } from './link-policy';

describe('링크 입력', () => {
  it.each([
    ['https://example.com/a?b=1', 'https://example.com/a?b=1'],
    ['HTTP://EXAMPLE.COM', 'HTTP://EXAMPLE.COM'],
    ['  https://example.com  ', 'https://example.com'],
    ['mailto:me@example.com', 'mailto:me@example.com'],
    ['example.com/path', 'https://example.com/path'],
    ['www.example.co.kr', 'https://www.example.co.kr'],
    ['localhost:5173/notes', 'https://localhost:5173/notes'],
    ['me@example.com', 'mailto:me@example.com'],
  ])('%s 는 %s 로 넣는다', (raw, href) => {
    expect(readLinkInput(raw)).toEqual({ kind: 'link', href });
  });

  it.each([
    'javascript:alert(1)',
    'JavaScript:alert(1)',
    'data:text/html,<b>x</b>',
    'vbscript:msgbox(1)',
    'file:///etc/passwd',
    'ftp://example.com',
    'tel:010',
  ])('%s 는 거절한다', raw => {
    expect(readLinkInput(raw)).toMatchObject({ kind: 'invalid', message: 'http, https, mailto 주소만 넣을 수 있습니다.' });
  });

  it.each(['https://', 'http:/example.com', '그냥 글자', 'abc'])('%s 는 주소 형식이 아니다', raw => {
    expect(readLinkInput(raw).kind).toBe('invalid');
  });

  it('비우면 링크를 지운다', () => {
    expect(readLinkInput('   ')).toEqual({ kind: 'remove' });
  });
});

describe('저장할 수 있는 링크', () => {
  it.each(['https://a.b', 'http://a.b', 'mailto:a@b.c', 'tel:+8210', '/pages/1', '#h', '?q=1'])('%s 는 안전하다', href => {
    expect(isSafeHref(href)).toBe(true);
  });

  it.each(['javascript:alert(1)', ' javascript:alert(1)', 'data:text/html,x', 'vbscript:x', 'java\nscript:x', '', null, 42])(
    '%s 는 안전하지 않다',
    href => {
      expect(isSafeHref(href)).toBe(false);
    },
  );
});
