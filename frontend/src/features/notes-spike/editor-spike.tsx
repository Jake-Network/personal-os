'use client';

import { useEffect, useState } from 'react';

import { type Editor, type JSONContent } from '@tiptap/core';
import { Placeholder } from '@tiptap/extensions';
import { EditorContent, useEditor, useEditorState } from '@tiptap/react';

import { Button } from '@/components/ui/button';

import { BlockDragHandle } from './block-drag-handle';
import { editorExtensions, withBlockIds } from './extensions';
import { fromMarkdown, toMarkdown, withoutBlockIds } from './markdown';
import { SAMPLE_MARKDOWN } from './sample';
import { SlashMenu } from './slash-menu';

import './editor-spike.css';

const extensions = [
  ...editorExtensions,
  SlashMenu,
  BlockDragHandle,
  Placeholder.configure({ placeholder: "내용을 입력하거나 '/'로 블록을 고르세요" }),
];

const MARKS = [
  { label: '굵게', name: 'bold', run: (editor: Editor) => editor.chain().focus().toggleBold().run() },
  { label: '기울임', name: 'italic', run: (editor: Editor) => editor.chain().focus().toggleItalic().run() },
  { label: '취소선', name: 'strike', run: (editor: Editor) => editor.chain().focus().toggleStrike().run() },
  { label: '코드', name: 'code', run: (editor: Editor) => editor.chain().focus().toggleCode().run() },
  { label: '하이라이트', name: 'highlight', run: (editor: Editor) => editor.chain().focus().toggleHighlight().run() },
];

/** What the markdown round trip did to the current document. */
type RoundTrip = { same: boolean; error?: string };

function checkRoundTrip(json: JSONContent): RoundTrip {
  try {
    const before = withoutBlockIds(json);
    return { same: JSON.stringify(fromMarkdown(toMarkdown(before))) === JSON.stringify(before) };
  } catch (error) {
    return { same: false, error: error instanceof Error ? error.message : String(error) };
  }
}

type Snapshot = { json: JSONContent; markdown: string; roundTrip: RoundTrip };

function snapshotOf(editor: Editor): Snapshot {
  const json = editor.getJSON();
  return { json, markdown: toMarkdown(json), roundTrip: checkRoundTrip(json) };
}

/** Dev-only page for Phase 0: nothing here is saved. Reloading the page discards the content. */
export function EditorSpike() {
  const [panel, setPanel] = useState<'markdown' | 'json'>('markdown');
  const [initial] = useState(() => withBlockIds(fromMarkdown(SAMPLE_MARKDOWN)));
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const editor = useEditor({
    extensions,
    // Next renders this component on the server first; Tiptap must not touch the DOM until it mounts.
    immediatelyRender: false,
    content: initial,
    editorProps: { attributes: { class: 'notes-editor', 'aria-label': '본문', spellcheck: 'false' } },
  });
  // Runs on every transaction, cursor moves included, so it only reads cheap editor state.
  const state = useEditorState({
    editor,
    selector: ({ editor: current }) =>
      current && {
        canUndo: current.can().undo(),
        canRedo: current.can().redo(),
        active: MARKS.filter(mark => current.isActive(mark.name)).map(mark => mark.name),
      },
  });

  // Serializing and re-parsing the whole document is too slow to do per keystroke: refresh the panel once typing pauses.
  useEffect(() => {
    if (!editor) return;
    let timer = window.setTimeout(() => setSnapshot(snapshotOf(editor)), 0);
    const schedule = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setSnapshot(snapshotOf(editor)), 300);
    };
    editor.on('update', schedule);
    return () => {
      window.clearTimeout(timer);
      editor.off('update', schedule);
    };
  }, [editor]);

  /** Switching the panel also refreshes it at once, so what is shown never lags behind the click. */
  const show = (next: 'markdown' | 'json') => {
    setPanel(next);
    if (editor) setSnapshot(snapshotOf(editor));
  };

  if (!editor || !state || !snapshot) return <p className='p-6 text-muted-foreground'>편집기를 불러오는 중입니다.</p>;

  return (
    <main className='mx-auto grid max-w-[1400px] gap-4 p-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]'>
      <section className='min-w-0'>
        <h1 className='text-xl'>편집기 스파이크</h1>
        <p className='mb-3 text-xs text-muted-foreground'>개발용 임시 화면입니다. 내용은 저장되지 않으며 새로 고치면 사라집니다.</p>
        <div className='mb-2 flex flex-wrap gap-1.5' role='toolbar' aria-label='서식'>
          <Button size='sm' disabled={!state.canUndo} onClick={() => editor.chain().focus().undo().run()}>
            실행 취소
          </Button>
          <Button size='sm' disabled={!state.canRedo} onClick={() => editor.chain().focus().redo().run()}>
            다시 실행
          </Button>
          {MARKS.map(mark => (
            <Button key={mark.name} size='sm' aria-pressed={state.active.includes(mark.name)} onClick={() => mark.run(editor)}>
              {mark.label}
            </Button>
          ))}
          <Button size='sm' onClick={() => editor.commands.setContent(withBlockIds(fromMarkdown(toMarkdown(editor.getJSON()))))}>
            마크다운으로 내보냈다가 다시 불러오기
          </Button>
          <Button size='sm' onClick={() => editor.commands.setContent(withBlockIds(fromMarkdown(SAMPLE_MARKDOWN)))}>
            예시로 되돌리기
          </Button>
          <Button size='sm' variant='destructive' onClick={() => editor.commands.clearContent(true)}>
            비우기
          </Button>
        </div>
        <div className='notes-editor-host rounded-md border bg-card' data-block-drag-host>
          <EditorContent editor={editor} />
        </div>
      </section>
      <aside className='min-w-0'>
        <div className='mb-2 flex items-center gap-1.5'>
          <Button size='sm' aria-pressed={panel === 'markdown'} onClick={() => show('markdown')}>
            마크다운
          </Button>
          <Button size='sm' aria-pressed={panel === 'json'} onClick={() => show('json')}>
            JSON (블록 ID 포함)
          </Button>
          <span className='text-xs' role='status' data-testid='roundtrip-status'>
            {snapshot.roundTrip.error
              ? `왕복 실패: ${snapshot.roundTrip.error}`
              : snapshot.roundTrip.same
                ? '왕복 결과 같음'
                : '왕복하면 달라짐 (빈 항목·표 구조 등 알려진 정규화일 수 있음)'}
          </span>
        </div>
        <pre className='max-h-[80vh] overflow-auto rounded-md border bg-muted p-3 text-xs' data-testid='spike-output'>
          {panel === 'markdown' ? snapshot.markdown : JSON.stringify(snapshot.json, null, 2)}
        </pre>
      </aside>
    </main>
  );
}
