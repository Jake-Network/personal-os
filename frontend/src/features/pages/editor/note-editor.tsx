'use client';

import { useEffect, useRef, useState } from 'react';

import { type Editor, type JSONContent } from '@tiptap/core';
import { EditorContent, useEditor } from '@tiptap/react';

import { cn } from '@/lib/utils';

import { collectAttachments } from './attachment-image';
import { buildEditorExtensions } from './editor-extensions';
import { withBlockIds } from './extensions';
import { FormattingToolbar } from './formatting-toolbar';
import { EditorBridge, type MentionTarget } from './types';

import './note-editor.css';

export interface NoteEditorProps {
  /** ProseMirror document JSON, or null for an empty page. Read once: give the editor a new React key to load another page. */
  initialContent: JSONContent | null;
  /** false renders the document read-only (revision preview). */
  editable?: boolean;
  /** Called on every document change with the whole document, block IDs included. The caller debounces. */
  onChange?: (doc: JSONContent) => void;
  /** Pasted, dropped and slash-menu images go through this; the editor stores only the returned attachment ID. */
  uploadImage?: (file: File) => Promise<{ attachmentId: number }>;
  /** The '@' and '[[' page picker. */
  searchPages?: (query: string) => Promise<MentionTarget[]>;
  /** Structured records the '@' picker also offers (goals, tasks, projects, applications, decisions). */
  searchRecords?: (query: string) => MentionTarget[];
  /** Slash "하위 페이지": creates the page and the editor inserts a mention of it. */
  createSubpage?: () => Promise<MentionTarget>;
  onOpenMention?: (target: { table: string; id: number }) => void;
  /** `${table}:${id}` -> current title, shown instead of the label stored in the mention. */
  mentionLabels?: Record<string, string>;
  /** `${table}:${id}` -> page icon (emoji); a page without one shows a document glyph. */
  mentionIcons?: Record<string, string | null | undefined>;
  /** `${table}:${id}` -> a record's current state, shown after its title (live card). */
  mentionDetails?: Record<string, string | null | undefined>;
  /** Tables whose records have all loaded: a mention missing from `mentionLabels` is shown as gone. */
  resolvedTables?: ReadonlySet<string>;
  autoFocus?: boolean;
  className?: string;
  /** Receives the Tiptap editor once it exists, and null when it goes away (focusing the body from a title field, tests). */
  onEditorReady?: (editor: Editor | null) => void;
}

const EMPTY_DOC: JSONContent = { type: 'doc', content: [{ type: 'paragraph' }] };

/** The page body editor: Notion-style blocks over the page schema, with no saving of its own. */
export function NoteEditor({
  initialContent,
  editable = true,
  onChange,
  uploadImage,
  searchPages,
  searchRecords,
  createSubpage,
  onOpenMention,
  mentionLabels,
  mentionIcons,
  mentionDetails,
  resolvedTables,
  autoFocus = false,
  className,
  onEditorReady,
}: NoteEditorProps) {
  // Built once per editor: the content is read once (the caller remounts per page) and the plugins hold the bridge.
  const [setup] = useState(() => {
    const bridge = new EditorBridge();
    collectAttachments(initialContent, bridge.ownedAttachments);
    // Blocks get IDs before the document enters the editor, so loading never needs a follow-up (undoable) ID transaction.
    return { bridge, extensions: buildEditorExtensions(bridge), content: withBlockIds(initialContent ?? EMPTY_DOC) };
  });
  const { bridge } = setup;
  const handlers = useRef({ onChange, onEditorReady });

  useEffect(() => {
    handlers.current = { onChange, onEditorReady };
    bridge.sync({ uploadImage, searchPages, searchRecords, createSubpage, onOpenMention, mentionLabels, mentionIcons, mentionDetails, resolvedTables });
  });

  const editor = useEditor({
    extensions: setup.extensions,
    content: setup.content,
    editable,
    // Next renders this component on the server first; Tiptap must not touch the DOM until it mounts.
    immediatelyRender: false,
    autofocus: autoFocus ? 'end' : false,
    editorProps: { attributes: { class: 'notes-editor', 'aria-label': '본문', spellcheck: 'false' } },
    onUpdate: ({ editor: current }) => handlers.current.onChange?.(current.getJSON()),
  });

  useEffect(() => {
    if (editor && editor.isEditable !== editable) editor.setEditable(editable, false);
  }, [editor, editable]);

  useEffect(() => {
    if (!editor) return;
    handlers.current.onEditorReady?.(editor);
    return () => handlers.current.onEditorReady?.(null);
  }, [editor]);

  return (
    <div className={cn('notes-editor-host', !editable && 'is-readonly', className)} data-block-drag-host>
      <EditorContent editor={editor} />
      {editor && editable ? <FormattingToolbar editor={editor} bridge={bridge} /> : null}
    </div>
  );
}
