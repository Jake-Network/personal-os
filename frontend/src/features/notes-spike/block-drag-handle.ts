import { Extension } from '@tiptap/core';
import { type EditorState, NodeSelection, Plugin, PluginKey } from '@tiptap/pm/state';
import { dropPoint } from '@tiptap/pm/transform';
import { type EditorView } from '@tiptap/pm/view';

/*
 * Drag handle for top-level blocks. The official @tiptap/extension-drag-handle is MIT and on the public registry, but
 * it imports @tiptap/extension-collaboration and @tiptap/y-tiptap (Yjs) unconditionally, and this app does not adopt a
 * CRDT. The handle finds the block under the pointer, selects it and starts a native drag; the plugin moves the block on drop.
 */
const key = new PluginKey('blockDragHandle');

class HandleView {
  private readonly handle: HTMLButtonElement;
  private host: HTMLElement | null = null;
  private blockPos: number | null = null;

  constructor(private readonly view: EditorView) {
    this.handle = document.createElement('button');
    this.handle.type = 'button';
    this.handle.className = 'block-drag-handle';
    this.handle.draggable = true;
    this.handle.hidden = true;
    this.handle.textContent = '⋮⋮';
    this.handle.setAttribute('aria-label', '블록 이동 (끌어서 옮기기, 누르면 선택)');
    this.handle.addEventListener('dragstart', this.onDragStart);
    this.handle.addEventListener('dragend', this.onDragEnd);
    this.handle.addEventListener('click', this.onClick);
    view.dom.addEventListener('keydown', this.hide);
    this.mount();
  }

  /**
   * Attaches to the element that owns the gutter: the nearest `[data-block-drag-host]`, which must be positioned
   * because the handle is placed absolutely inside it. The view can be built before it is in the page, so the host is
   * resolved again on every update.
   */
  private mount() {
    const host = this.view.dom.closest<HTMLElement>('[data-block-drag-host]') ?? this.view.dom.parentElement;
    if (host === this.host) return;
    this.unmount();
    this.host = host;
    if (!host) return;
    host.addEventListener('mousemove', this.onMouseMove);
    host.addEventListener('mouseleave', this.hide);
    host.appendChild(this.handle);
  }

  private unmount() {
    this.host?.removeEventListener('mousemove', this.onMouseMove);
    this.host?.removeEventListener('mouseleave', this.hide);
    this.handle.remove();
  }

  update(view: EditorView, previous: EditorState) {
    this.mount();
    // A remembered position is only valid for the document it was read from.
    if (!previous.doc.eq(view.state.doc)) {
      this.blockPos = null;
      this.hide();
    }
  }

  /** The top-level block element on the pointer's row, including when the pointer is in the gutter beside it. */
  private blockAt(event: MouseEvent): HTMLElement | null {
    let target = event.target as HTMLElement | null;
    while (target && target.parentElement !== this.view.dom) target = target.parentElement;
    if (target) return target;
    for (const child of Array.from(this.view.dom.children)) {
      const rect = child.getBoundingClientRect();
      if (event.clientY >= rect.top && event.clientY <= rect.bottom) return child as HTMLElement;
    }
    return null;
  }

  private onMouseMove = (event: MouseEvent) => {
    if (event.target === this.handle || !this.view.editable) return;
    const block = this.blockAt(event);
    if (!block) return;
    const inside = this.view.posAtDOM(block, 0);
    const $pos = this.view.state.doc.resolve(inside);
    this.blockPos = $pos.depth >= 1 ? $pos.before(1) : inside;
    if (!this.host) return;
    const top = block.getBoundingClientRect().top - this.host.getBoundingClientRect().top - this.host.clientTop + this.host.scrollTop;
    this.handle.style.top = `${top}px`;
    this.handle.hidden = false;
  };

  private hide = () => {
    this.handle.hidden = true;
  };

  private select(): NodeSelection | null {
    const { state } = this.view;
    if (this.blockPos === null || !state.doc.nodeAt(this.blockPos)) return null;
    const selection = NodeSelection.create(state.doc, this.blockPos);
    this.view.dispatch(state.tr.setSelection(selection));
    return selection;
  }

  private onClick = () => {
    if (this.select()) this.view.focus();
  };

  private onDragStart = (event: DragEvent) => {
    const selection = this.select();
    if (!selection || !event.dataTransfer) return;
    const block = this.view.nodeDOM(selection.from);
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', selection.node.textContent);
    if (block instanceof HTMLElement) event.dataTransfer.setDragImage(block, 0, 0);
    // Lets the drop cursor show where the block will land; the move itself is done in handleDrop below.
    this.view.dragging = { slice: selection.content(), move: true };
    this.view.dispatch(this.view.state.tr.setMeta(key, selection.from));
  };

  private onDragEnd = () => {
    // The drop handler reads view.dragging; clear it only after that has run (ProseMirror uses the same delay).
    window.setTimeout(() => {
      this.view.dragging = null;
      if (key.getState(this.view.state) !== null) this.view.dispatch(this.view.state.tr.setMeta(key, null));
    }, 50);
    this.hide();
  };

  destroy() {
    this.unmount();
    this.view.dom.removeEventListener('keydown', this.hide);
  }
}

export const BlockDragHandle = Extension.create({
  name: 'blockDragHandle',
  addProseMirrorPlugins() {
    return [
      new Plugin({
        key,
        view: view => new HandleView(view),
        props: {
          /*
           * Moves the block itself instead of letting ProseMirror re-insert the dragged slice. The slice passes through
           * UniqueID's paste filter, which can strip the block IDs (observed after an earlier paste), and a moved block
           * must keep its ID.
           */
          handleDrop(view, event) {
            const from = key.getState(view.state) as number | null | undefined;
            const source = typeof from === 'number' ? view.state.doc.nodeAt(from) : null;
            const at = view.posAtCoords({ left: event.clientX, top: event.clientY });
            if (typeof from !== 'number' || !source || !at) return false;
            const slice = NodeSelection.create(view.state.doc, from).content();
            const target = dropPoint(view.state.doc, at.pos, slice) ?? at.pos;
            if (target >= from && target <= from + source.nodeSize) return true;
            const tr = view.state.tr.delete(from, from + source.nodeSize);
            const inserted = tr.mapping.map(target);
            tr.insert(inserted, source);
            view.dispatch(tr.setSelection(NodeSelection.create(tr.doc, inserted)).setMeta(key, null).scrollIntoView());
            event.preventDefault();
            return true;
          },
        },
        // The position of the block being dragged by the handle, kept in step with the document while the drag lasts.
        state: {
          init: () => null as number | null,
          apply(tr, value: number | null) {
            const next = tr.getMeta(key) as number | null | undefined;
            if (next !== undefined) return next;
            return value === null ? null : tr.mapping.map(value);
          },
        },
      }),
    ];
  },
});
