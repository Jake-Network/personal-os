import { type Editor, Extension } from '@tiptap/core';
import { type Node as PMNode, type NodeType } from '@tiptap/pm/model';
import { type EditorState, Plugin, PluginKey } from '@tiptap/pm/state';
import { insertPoint } from '@tiptap/pm/transform';
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view';

import { errorMessage } from '@/api-client/api-error';
import { notify } from '@/components/notify';

import { isAttachmentId } from './attachment-image';
import { type EditorBridge, type MentionTarget } from './types';

/*
 * Inserts that wait on the server (an image upload, a new subpage) show a placeholder widget where the result will go.
 * The placeholder is a decoration, not document content: it is never saved, never in undo history, and its position
 * follows the edits made while waiting. Nothing is inserted when the request fails.
 */

type Pending = { id: object; pos: number; dom: HTMLElement } | { id: object; remove: true };

const pendingKey = new PluginKey<DecorationSet>('pendingInsert');

const pendingPlugin = new Plugin<DecorationSet>({
  key: pendingKey,
  state: {
    init: () => DecorationSet.empty,
    apply(tr, set) {
      let next = set.map(tr.mapping, tr.doc);
      const meta = tr.getMeta(pendingKey) as Pending | undefined;
      if (meta && 'remove' in meta) next = next.remove(next.find(undefined, undefined, spec => spec.id === meta.id));
      else if (meta) next = next.add(tr.doc, [Decoration.widget(meta.pos, meta.dom, { id: meta.id, side: -1 })]);
      return next;
    },
  },
  props: { decorations: state => pendingKey.getState(state) },
});

function pendingPos(state: EditorState, id: object): number | null {
  const found = pendingKey.getState(state)?.find(undefined, undefined, spec => spec.id === id);
  return found?.length ? found[0].from : null;
}

/**
 * Where a block inserted "at the cursor" goes: before an empty paragraph (which stays as the line to keep typing on),
 * otherwise after the text block the cursor is in.
 */
export function blockInsertPos(state: EditorState, pos: number): number {
  const $pos = state.doc.resolve(pos);
  for (let depth = $pos.depth; depth > 0; depth -= 1) {
    const node = $pos.node(depth);
    if (!node.isTextblock) continue;
    return node.type.name === 'paragraph' && node.content.size === 0 ? $pos.before(depth) : $pos.after(depth);
  }
  return pos;
}

/** A position near `pos` where a node of `type` fits; after the top-level block when nothing closer does (a table cell). */
function placeFor(doc: PMNode, pos: number, type: NodeType): number {
  const near = insertPoint(doc, pos, type);
  if (near !== null && near !== undefined) return near;
  const $pos = doc.resolve(pos);
  return $pos.depth >= 1 ? $pos.after(1) : pos;
}

function placeholder(text: string, previewUrl?: string) {
  const dom = document.createElement('div');
  dom.className = 'note-pending';
  dom.setAttribute('role', 'status');
  dom.contentEditable = 'false';
  if (previewUrl) {
    const img = document.createElement('img');
    img.src = previewUrl;
    img.alt = '';
    dom.appendChild(img);
  }
  const label = document.createElement('span');
  label.className = 'note-pending-label';
  label.textContent = text;
  dom.appendChild(label);
  return dom;
}

async function waitAndInsert<T>(
  view: EditorView,
  pos: number,
  dom: HTMLElement,
  request: () => Promise<T>,
  build: (result: T, state: EditorState) => PMNode | PMNode[] | null,
  failure: string,
) {
  const id = {};
  view.dispatch(view.state.tr.setMeta(pendingKey, { id, pos, dom }));
  try {
    const result = await request();
    if (view.isDestroyed) return;
    const at = pendingPos(view.state, id);
    const tr = view.state.tr.setMeta(pendingKey, { id, remove: true });
    const nodes = build(result, view.state);
    if (at !== null && nodes) {
      const list = Array.isArray(nodes) ? nodes : [nodes];
      const target = list[0].isBlock ? placeFor(tr.doc, at, list[0].type) : at;
      tr.insert(target, list);
    }
    view.dispatch(tr);
  } catch (error) {
    if (view.isDestroyed) return;
    view.dispatch(view.state.tr.setMeta(pendingKey, { id, remove: true }));
    const reason = errorMessage(error);
    notify.error(reason ? `${failure} ${reason}` : failure);
  }
}

export const isImageFile = (file: File) => file.type.startsWith('image/');

/** Uploads one image through the caller's `uploadImage` and inserts the image block where the cursor was. */
export function uploadImage(view: EditorView, bridge: EditorBridge, file: File, at: number) {
  const upload = bridge.callbacks.uploadImage;
  if (!upload) {
    notify.error('이 화면에서는 이미지를 넣을 수 없습니다.');
    return;
  }
  if (!isImageFile(file)) {
    notify.error('이미지 파일만 넣을 수 있습니다.');
    return;
  }
  const preview = URL.createObjectURL(file);
  void waitAndInsert(
    view,
    blockInsertPos(view.state, at),
    placeholder('이미지를 올리는 중…', preview),
    () => upload(file),
    (result, state) => {
      if (!isAttachmentId(result?.attachmentId)) throw new Error('서버가 첨부 번호를 돌려주지 않았습니다.');
      bridge.ownedAttachments.add(result.attachmentId);
      return state.schema.nodes.image.create({ attachmentId: result.attachmentId });
    },
    '이미지를 올리지 못했습니다.',
  ).finally(() => URL.revokeObjectURL(preview));
}

/** Opens the file picker and uploads the chosen images at the cursor. */
export function pickImages(editor: Editor, bridge: EditorBridge) {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = 'image/*';
  input.multiple = true;
  input.onchange = () => {
    const at = editor.state.selection.from;
    for (const picked of Array.from(input.files ?? [])) uploadImage(editor.view, bridge, picked, at);
  };
  input.click();
}

/** Creates a subpage through the caller's `createSubpage` and inserts a mention of it at the cursor. */
export function insertSubpage(editor: Editor, bridge: EditorBridge) {
  const create = bridge.callbacks.createSubpage;
  if (!create) return;
  const at = editor.state.selection.from;
  void waitAndInsert<MentionTarget>(
    editor.view,
    at,
    placeholder('하위 페이지를 만드는 중…'),
    () => create(),
    (target, state) => [state.schema.nodes.recordMention.create({ table: target.table, id: target.id, label: target.label }), state.schema.text(' ')],
    '하위 페이지를 만들지 못했습니다.',
  );
}

/** Pasted and dropped image files go to the server; nothing else about paste or drop changes. */
export function createImageUpload(bridge: EditorBridge) {
  return Extension.create({
    name: 'imageUpload',
    addProseMirrorPlugins() {
      return [
        pendingPlugin,
        new Plugin({
          key: new PluginKey('imageUpload'),
          props: {
            handlePaste(view, event) {
              const files = Array.from(event.clipboardData?.files ?? []).filter(isImageFile);
              if (!files.length) return false;
              for (const file of files) uploadImage(view, bridge, file, view.state.selection.from);
              return true;
            },
            handleDrop(view, event, _slice, moved) {
              if (moved) return false;
              const files = Array.from(event.dataTransfer?.files ?? []).filter(isImageFile);
              if (!files.length) return false;
              const at = view.posAtCoords({ left: event.clientX, top: event.clientY });
              event.preventDefault();
              for (const file of files) uploadImage(view, bridge, file, at?.pos ?? view.state.selection.from);
              return true;
            },
          },
        }),
      ];
    },
  });
}
