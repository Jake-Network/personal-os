import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { NoteAppendTarget, noteAppendTarget } from './proposal-card';

describe('note append target', () => {
  it('names the note, or the journal date fixed when the proposal was made', () => {
    expect(noteAppendTarget({ page_id: 4, text: 'x' })).toEqual({ page: 4 });
    expect(noteAppendTarget({ record_date: '2026-12-19', text: 'x' })).toEqual({ date: '2026-12-19' });
    expect(noteAppendTarget({ text: 'x' })).toBeNull();
    expect(noteAppendTarget({ record_date: 'tomorrow' })).toBeNull();
  });

  it('shows the journal date on the card', () => {
    const html = renderToStaticMarkup(createElement(NoteAppendTarget, { payload: { record_date: '2026-12-19', text: '10km' } }));
    expect(html).toContain('2026-12-19 일기에 추가');
    expect(renderToStaticMarkup(createElement(NoteAppendTarget, { payload: { text: '10km' } }))).toContain('정해지지 않은');
  });
});
