'use client';

import { type FormEvent, type KeyboardEvent, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { autoUpdate, computePosition, flip, offset, shift } from '@floating-ui/dom';
import { type Editor, posToDOMRect } from '@tiptap/core';
import { NodeSelection } from '@tiptap/pm/state';
import { useEditorState } from '@tiptap/react';
import { Bold, Code, Highlighter, Italic, Link, Strikethrough } from 'lucide-react';

import { readLinkInput } from './link-policy';
import { type EditorBridge } from './types';

const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);
const MOD = IS_MAC ? '⌘' : 'Ctrl+';

const MARKS = [
  { name: 'bold', label: '굵게', shortcut: `${MOD}B`, Icon: Bold, run: (editor: Editor) => editor.chain().focus().toggleBold().run() },
  { name: 'italic', label: '기울임', shortcut: `${MOD}I`, Icon: Italic, run: (editor: Editor) => editor.chain().focus().toggleItalic().run() },
  {
    name: 'strike',
    label: '취소선',
    shortcut: `${MOD}⇧S`,
    Icon: Strikethrough,
    run: (editor: Editor) => editor.chain().focus().toggleStrike().run(),
  },
  { name: 'code', label: '코드', shortcut: `${MOD}E`, Icon: Code, run: (editor: Editor) => editor.chain().focus().toggleCode().run() },
  {
    name: 'highlight',
    label: '하이라이트',
    shortcut: `${MOD}⇧H`,
    Icon: Highlighter,
    run: (editor: Editor) => editor.chain().focus().toggleHighlight().run(),
  },
] as const;

type LinkDraft = { from: number; to: number; value: string; error: string | null };

/** True for a non-empty text selection outside code: the selections the toolbar formats. */
function formattable(editor: Editor) {
  const { selection } = editor.state;
  if (selection.empty || selection instanceof NodeSelection || '$anchorCell' in selection) return false;
  return !editor.isActive('codeBlock') && editor.state.doc.textBetween(selection.from, selection.to, ' ', ' ').length > 0;
}

/**
 * The floating toolbar over a text selection (Notion's "bubble menu"), with a link box that Mod-K also opens. It stays
 * hidden while the mouse is still selecting, so it does not jump around under the pointer.
 */
export function FormattingToolbar({ editor, bridge }: { editor: Editor; bridge: EditorBridge }) {
  const [selecting, setSelecting] = useState(false);
  const [draft, setDraft] = useState<LinkDraft | null>(null);
  const floating = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);

  const state = useEditorState({
    editor,
    selector: ({ editor: current }) => ({
      formattable: formattable(current),
      focused: current.isFocused,
      editable: current.isEditable,
      from: current.state.selection.from,
      to: current.state.selection.to,
      active: MARKS.filter(mark => current.isActive(mark.name)).map(mark => mark.name as string),
      href: (current.getAttributes('link').href as string | undefined) ?? null,
    }),
  });

  // A draft belongs to the range it was opened for; moving the selection elsewhere drops it.
  const linkOpen = draft !== null && draft.from === state.from && draft.to === state.to;
  const visible = state.formattable && state.editable && !selecting && (state.focused || linkOpen);

  useEffect(() => {
    const dom = editor.view.dom;
    const down = (event: MouseEvent) => {
      if (event.button === 0) setSelecting(true);
    };
    const up = () => setSelecting(false);
    dom.addEventListener('mousedown', down);
    window.addEventListener('mouseup', up);
    return () => {
      dom.removeEventListener('mousedown', down);
      window.removeEventListener('mouseup', up);
    };
  }, [editor]);

  useEffect(() => {
    bridge.setLinkOpener(() => {
      if (!editor.isEditable) return false;
      if (editor.state.selection.empty) {
        if (!editor.isActive('link')) return false;
        editor.chain().focus().extendMarkRange('link').run();
      } else if (!formattable(editor)) return false;
      const { from, to } = editor.state.selection;
      setDraft({ from, to, value: (editor.getAttributes('link').href as string | undefined) ?? '', error: null });
      return true;
    });
    return () => bridge.setLinkOpener(null);
  }, [bridge, editor]);

  useEffect(() => {
    if (linkOpen) input.current?.focus();
  }, [linkOpen]);

  useLayoutEffect(() => {
    const element = floating.current;
    if (!visible || !element) return;
    const reference = {
      getBoundingClientRect: () => posToDOMRect(editor.view, editor.state.selection.from, editor.state.selection.to),
      contextElement: editor.view.dom,
    };
    return autoUpdate(reference, element, () => {
      void computePosition(reference, element, {
        strategy: 'fixed',
        placement: 'top',
        middleware: [offset(8), flip({ fallbackPlacements: ['bottom'] }), shift({ padding: 8 })],
      }).then(({ x, y }) => {
        element.style.left = `${x}px`;
        element.style.top = `${y}px`;
        element.style.visibility = 'visible';
      });
    });
  }, [visible, editor, state.from, state.to, linkOpen]);

  if (!visible) return null;

  const closeLink = () => {
    setDraft(null);
    editor.commands.focus();
  };

  const submitLink = (event: FormEvent) => {
    event.preventDefault();
    if (!draft) return;
    const result = readLinkInput(draft.value);
    if (result.kind === 'invalid') {
      setDraft({ ...draft, error: result.message });
      return;
    }
    const chain = editor.chain().focus().setTextSelection({ from: draft.from, to: draft.to }).extendMarkRange('link');
    if (result.kind === 'remove') chain.unsetLink().run();
    else chain.setLink({ href: result.href }).run();
    setDraft(null);
  };

  const onLinkKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      closeLink();
    }
  };

  return createPortal(
    <div
      ref={floating}
      className='note-toolbar'
      role='toolbar'
      aria-label='서식'
      style={{ position: 'fixed', left: 0, top: 0, visibility: 'hidden' }}>
      {linkOpen ? (
        <form className='note-toolbar-link' onSubmit={submitLink}>
          <input
            ref={input}
            type='text'
            inputMode='url'
            aria-label='링크 주소'
            aria-invalid={draft.error ? true : undefined}
            aria-describedby={draft.error ? 'note-link-error' : undefined}
            placeholder='https:// 주소 붙여넣기'
            value={draft.value}
            onChange={event => setDraft({ ...draft, value: event.target.value, error: null })}
            onKeyDown={onLinkKeyDown}
          />
          <button type='submit'>적용</button>
          {state.href ? (
            <button type='button' onClick={() => setDraft({ ...draft, value: '' })} aria-label='링크 지우기'>
              지우기
            </button>
          ) : null}
          {draft.error ? (
            <p id='note-link-error' role='alert' className='note-toolbar-error'>
              {draft.error}
            </p>
          ) : null}
        </form>
      ) : (
        <>
          {MARKS.map(({ name, label, shortcut, Icon, run }) => (
            <button
              key={name}
              type='button'
              aria-label={label}
              title={`${label} (${shortcut})`}
              aria-pressed={state.active.includes(name)}
              onMouseDown={event => event.preventDefault()}
              onClick={() => run(editor)}>
              <Icon aria-hidden size={15} strokeWidth={2.25} />
            </button>
          ))}
          <span className='note-toolbar-divider' aria-hidden />
          <button
            type='button'
            aria-label='링크'
            title={`링크 (${MOD}K)`}
            aria-pressed={state.href !== null}
            onMouseDown={event => event.preventDefault()}
            onClick={() => bridge.openLink()}>
            <Link aria-hidden size={15} strokeWidth={2.25} />
            <span>링크</span>
          </button>
        </>
      )}
    </div>,
    document.body,
  );
}
