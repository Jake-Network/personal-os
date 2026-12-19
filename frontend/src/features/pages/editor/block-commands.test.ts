import { getSchema, type JSONContent } from '@tiptap/core';
import { Node as PMNode } from '@tiptap/pm/model';
import { type Command, EditorState, NodeSelection, TextSelection } from '@tiptap/pm/state';
import { describe, expect, it } from 'vitest';

import { currentBlock, deleteBlockAt, duplicateBlock, duplicateBlockAt, moveBlock } from './block-commands';
import { editorExtensions } from './extensions';

// The editor schema: block IDs are an attribute only once UniqueID is in the extension list.
const schema = getSchema(editorExtensions);

const p = (id: string, text: string): JSONContent => ({ type: 'paragraph', attrs: { id }, content: [{ type: 'text', text }] });
const li = (id: string, pid: string, text: string): JSONContent => ({ type: 'listItem', attrs: { id }, content: [p(pid, text)] });
const doc = (...content: JSONContent[]) => PMNode.fromJSON(schema, { type: 'doc', content });

/** A state with the cursor inside the first text node whose text is `text` (at its end). */
function stateAt(node: PMNode, text: string): EditorState {
  let at = -1;
  node.descendants((child, pos) => {
    if (at < 0 && child.isText && child.text === text) at = pos + text.length;
  });
  return EditorState.create({ doc: node, selection: TextSelection.create(node, at) });
}

function run(state: EditorState, command: Command): EditorState | null {
  let next: EditorState | null = null;
  const ok = command(state, tr => {
    next = state.apply(tr);
  });
  return ok ? next : null;
}

const ids = (state: EditorState) => state.doc.content.content.map(node => `${node.type.name}:${node.attrs.id}`);
const textAtCursor = (state: EditorState) => state.selection.$from.parent.textContent;

describe('블록 이동 (Mod-Shift-↑/↓)', () => {
  const page = doc(p('a', '첫째'), p('b', '둘째'), p('c', '셋째'));

  it('현재 최상위 블록을 위로 옮기고 ID와 커서를 유지한다', () => {
    const moved = run(stateAt(page, '셋째'), moveBlock(-1))!;
    expect(ids(moved)).toEqual(['paragraph:a', 'paragraph:c', 'paragraph:b']);
    expect(textAtCursor(moved)).toBe('셋째');
    expect(moved.selection.$from.parentOffset).toBe(2);
  });

  it('아래로 옮긴다', () => {
    const moved = run(stateAt(page, '첫째'), moveBlock(1))!;
    expect(ids(moved)).toEqual(['paragraph:b', 'paragraph:a', 'paragraph:c']);
    expect(textAtCursor(moved)).toBe('첫째');
  });

  it('맨 위·맨 아래에서는 아무것도 하지 않는다', () => {
    expect(run(stateAt(page, '첫째'), moveBlock(-1))).toBeNull();
    expect(run(stateAt(page, '셋째'), moveBlock(1))).toBeNull();
  });

  it('목록 안에서는 항목 단위로 옮긴다', () => {
    const list = doc({ type: 'bulletList', attrs: { id: 'l' }, content: [li('i1', 'p1', '하나'), li('i2', 'p2', '둘')] }, p('z', '뒤'));
    const moved = run(stateAt(list, '둘'), moveBlock(-1))!;
    expect(moved.doc.child(0).content.content.map(item => item.attrs.id)).toEqual(['i2', 'i1']);
    expect(textAtCursor(moved)).toBe('둘');
    // The first item cannot leave its list by moving up.
    expect(run(moved, moveBlock(-1))).toBeNull();
  });

  it('블록 선택(NodeSelection)도 함께 옮긴다', () => {
    const state = EditorState.create({ doc: page, selection: NodeSelection.create(page, page.child(0).nodeSize) });
    const moved = run(state, moveBlock(-1))!;
    expect(ids(moved)).toEqual(['paragraph:b', 'paragraph:a', 'paragraph:c']);
    expect(moved.selection).toBeInstanceOf(NodeSelection);
    expect((moved.selection as NodeSelection).node.attrs.id).toBe('b');
  });

  it('현재 블록은 가장 안쪽 목록 항목, 아니면 최상위 블록이다', () => {
    const nested = doc({ type: 'blockquote', attrs: { id: 'q' }, content: [p('x', '인용 안')] });
    expect(currentBlock(stateAt(nested, '인용 안'))?.node.type.name).toBe('blockquote');
  });
});

describe('블록 복제 (Mod-D)와 삭제', () => {
  const page = doc(p('a', '첫째'), p('b', '둘째'));

  it('복제본은 바로 아래에 들어가고 블록 ID를 비운다 (편집기가 새 ID를 붙인다)', () => {
    const copied = run(stateAt(page, '첫째'), duplicateBlock)!;
    expect(ids(copied)).toEqual(['paragraph:a', 'paragraph:null', 'paragraph:b']);
    expect(copied.doc.child(1).textContent).toBe('첫째');
    expect(copied.selection.$from.index(0)).toBe(1);
  });

  it('목록 항목 복제는 안쪽 노드의 ID도 비운다', () => {
    const list = doc({ type: 'bulletList', attrs: { id: 'l' }, content: [li('i1', 'p1', '하나')] });
    const copied = run(stateAt(list, '하나'), duplicateBlock)!;
    const [first, second] = copied.doc.child(0).content.content;
    expect([first.attrs.id, first.child(0).attrs.id]).toEqual(['i1', 'p1']);
    expect([second.attrs.id, second.child(0).attrs.id]).toEqual([null, null]);
  });

  it('블록 메뉴의 복제는 복제본을 선택한다', () => {
    const copied = run(stateAt(page, '첫째'), duplicateBlockAt(page.child(0).nodeSize))!;
    expect(ids(copied)).toEqual(['paragraph:a', 'paragraph:b', 'paragraph:null']);
    expect((copied.selection as NodeSelection).node.textContent).toBe('둘째');
  });

  it('삭제는 그 블록만 지우고, 마지막 블록을 지우면 빈 문단 하나가 남는다', () => {
    const removed = run(stateAt(page, '첫째'), deleteBlockAt(0))!;
    expect(ids(removed)).toEqual(['paragraph:b']);
    const emptied = run(removed, deleteBlockAt(0))!;
    expect(emptied.doc.childCount).toBe(1);
    expect(emptied.doc.child(0).type.name).toBe('paragraph');
    expect(emptied.doc.child(0).content.size).toBe(0);
  });

  it('최상위 블록 위치가 아니면 아무것도 하지 않는다', () => {
    expect(run(stateAt(page, '첫째'), deleteBlockAt(1))).toBeNull();
  });
});
