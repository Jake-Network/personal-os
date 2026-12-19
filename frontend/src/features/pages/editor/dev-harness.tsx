'use client';

import { useEffect, useRef, useState } from 'react';

import { type Editor, type JSONContent } from '@tiptap/core';
import { useEditorState } from '@tiptap/react';

import { Button } from '@/components/ui/button';

import { SAMPLE_MARKDOWN } from './dev-sample';
import { withBlockIds } from './extensions';
import { fromMarkdown, toMarkdown, withoutBlockIds } from './markdown';
import { NoteEditor } from './note-editor';
import { type MentionTarget } from './types';

/*
 * Development harness for the page editor (`/dev/editor-spike`, next dev only). It drives NoteEditor through its public
 * props with in-memory fakes: nothing is saved, uploads return made-up attachment IDs, and reloading discards everything.
 */

const PAGES: MentionTarget[] = [
  { table: 'pages', id: 1, label: '주간 회고', icon: '🗓' },
  { table: 'pages', id: 2, label: '독서 노트', icon: '📚' },
  { table: 'pages', id: 3, label: '이직 준비', icon: null },
  { table: 'pages', id: 4, label: 'Project Alpha 회의록', icon: '📝' },
];

const wait = (ms: number) => new Promise(resolve => window.setTimeout(resolve, ms));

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

const snapshotOf = (json: JSONContent): Snapshot => ({ json, markdown: toMarkdown(json), roundTrip: checkRoundTrip(json) });

export function EditorDevHarness() {
  const [editor, setEditor] = useState<Editor | null>(null);
  const [panel, setPanel] = useState<'markdown' | 'json'>('markdown');
  const [initial] = useState(() => withBlockIds(fromMarkdown(SAMPLE_MARKDOWN)));
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [editable, setEditable] = useState(true);
  const [failUploads, setFailUploads] = useState(false);
  const [renamed, setRenamed] = useState(false);
  const [opened, setOpened] = useState<string | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const nextId = useRef(100);
  const failing = useRef(failUploads);

  useEffect(() => {
    failing.current = failUploads;
  }, [failUploads]);

  const state = useEditorState({
    editor,
    selector: ({ editor: current }) => current && { canUndo: current.can().undo(), canRedo: current.can().redo() },
  });

  // Serializing and re-parsing the whole document is too slow to do per keystroke: refresh the panel once typing pauses.
  const onChange = (doc: JSONContent) => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setSnapshot(snapshotOf(doc)), 300);
  };

  const onReady = (next: Editor | null) => {
    setEditor(next);
    if (next) setSnapshot(snapshotOf(next.getJSON()));
  };

  /** Switching the panel also refreshes it at once, so what is shown never lags behind the click. */
  const show = (next: 'markdown' | 'json') => {
    setPanel(next);
    if (editor) setSnapshot(snapshotOf(editor.getJSON()));
  };

  const uploadImage = async (file: File) => {
    await wait(400);
    if (failing.current) throw new Error(`${file.name}: 흉내 낸 업로드 실패`);
    nextId.current += 1;
    return { attachmentId: nextId.current };
  };
  const searchPages = async (query: string) => {
    await wait(80);
    const needle = query.toLowerCase();
    return PAGES.filter(target => target.label.toLowerCase().includes(needle));
  };
  const createSubpage = async () => {
    await wait(300);
    nextId.current += 1;
    return { table: 'pages', id: nextId.current, label: '새 하위 페이지', icon: null };
  };

  return (
    <main className='mx-auto grid max-w-[1400px] gap-4 p-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]'>
      <section className='min-w-0'>
        <h1 className='text-xl'>편집기 개발 화면</h1>
        <p className='mb-3 text-xs text-muted-foreground'>개발용 임시 화면입니다. 내용은 저장되지 않으며 새로 고치면 사라집니다.</p>
        <div className='mb-2 flex flex-wrap items-center gap-1.5' role='toolbar' aria-label='개발 도구'>
          <Button size='sm' disabled={!state?.canUndo} onClick={() => editor?.chain().focus().undo().run()}>
            실행 취소
          </Button>
          <Button size='sm' disabled={!state?.canRedo} onClick={() => editor?.chain().focus().redo().run()}>
            다시 실행
          </Button>
          <Button size='sm' onClick={() => editor?.commands.setContent(withBlockIds(fromMarkdown(toMarkdown(editor.getJSON()))))}>
            마크다운으로 내보냈다가 다시 불러오기
          </Button>
          <Button size='sm' onClick={() => editor?.commands.setContent(withBlockIds(fromMarkdown(SAMPLE_MARKDOWN)))}>
            예시로 되돌리기
          </Button>
          <Button size='sm' variant='destructive' onClick={() => editor?.commands.clearContent(true)}>
            비우기
          </Button>
          <Button size='sm' variant='ghost' aria-pressed={!editable} onClick={() => setEditable(value => !value)}>
            읽기 전용
          </Button>
          <Button size='sm' variant='ghost' aria-pressed={failUploads} onClick={() => setFailUploads(value => !value)}>
            업로드 실패 흉내
          </Button>
          <Button size='sm' variant='ghost' aria-pressed={renamed} onClick={() => setRenamed(value => !value)}>
            페이지 제목 바꾸기
          </Button>
        </div>
        <NoteEditor
          initialContent={initial}
          editable={editable}
          onChange={onChange}
          uploadImage={uploadImage}
          searchPages={searchPages}
          createSubpage={createSubpage}
          onOpenMention={target => setOpened(`${target.table}/${target.id}`)}
          mentionLabels={renamed ? { 'pages:2': '독서 노트 (새 제목)' } : undefined}
          mentionIcons={{ 'pages:1': '🗓', 'pages:2': '📚', 'pages:4': '📝' }}
          onEditorReady={onReady}
          className='rounded-md border bg-card'
        />
        <p className='mt-2 text-xs text-muted-foreground' role='status' data-testid='opened-mention'>
          {opened ? `열린 멘션: ${opened}` : '멘션을 누르면 여기에 표시됩니다.'}
        </p>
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
            {!snapshot
              ? ''
              : snapshot.roundTrip.error
                ? `왕복 실패: ${snapshot.roundTrip.error}`
                : snapshot.roundTrip.same
                  ? '왕복 결과 같음'
                  : '왕복하면 달라짐 (빈 항목·표 구조 등 알려진 정규화일 수 있음)'}
          </span>
        </div>
        <pre className='max-h-[80vh] overflow-auto rounded-md border bg-muted p-3 text-xs' data-testid='spike-output'>
          {!snapshot ? '' : panel === 'markdown' ? snapshot.markdown : JSON.stringify(snapshot.json, null, 2)}
        </pre>
      </aside>
    </main>
  );
}
