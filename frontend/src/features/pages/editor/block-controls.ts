import { computePosition, flip, offset, shift } from '@floating-ui/dom';
import { type Editor, Extension } from '@tiptap/core';
import { type EditorState, NodeSelection, Plugin, PluginKey, TextSelection } from '@tiptap/pm/state';
import { dropPoint } from '@tiptap/pm/transform';
import { type EditorView } from '@tiptap/pm/view';

import { deleteBlockAt, duplicateBlock, duplicateBlockAt, moveBlock } from './block-commands';
import { BLOCK_KINDS, canConvertBlock, convertBlockAt } from './block-transform';
import { setIcon } from './icons';

/*
 * Notion-style side controls for top-level blocks: "+" adds a line below and opens the slash menu, "⋮⋮" drags the block
 * or, when clicked, selects it and opens the block menu. The official @tiptap/extension-drag-handle imports Yjs
 * (@tiptap/extension-collaboration, @tiptap/y-tiptap) unconditionally, and this app does not adopt a CRDT (D2).
 */
const key = new PluginKey<number | null>('blockControls');

const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);
const MOD = IS_MAC ? '⌘' : 'Ctrl+';

type MenuAction = { label: string; icon: string; hint?: string; run: () => void; danger?: boolean };

/** The block menu: a small role="menu" popup next to the handle, driven by the keyboard as well as the mouse. */
class BlockMenu {
  readonly element = document.createElement('div');
  private readonly items: HTMLButtonElement[] = [];

  constructor(
    anchor: HTMLElement,
    sections: { title?: string; actions: MenuAction[] }[],
    private readonly onClose: (refocus: boolean) => void,
  ) {
    this.element.className = 'note-menu block-menu';
    this.element.setAttribute('role', 'menu');
    this.element.setAttribute('aria-label', '블록 메뉴');
    for (const section of sections) {
      if (section.title) {
        const title = document.createElement('div');
        title.className = 'note-menu-title';
        title.setAttribute('role', 'presentation');
        title.textContent = section.title;
        this.element.appendChild(title);
      }
      for (const action of section.actions) {
        const item = document.createElement('button');
        item.type = 'button';
        item.className = 'note-menu-option';
        item.setAttribute('role', 'menuitem');
        item.setAttribute('aria-label', action.label);
        if (action.danger) item.dataset.danger = 'true';
        const icon = document.createElement('span');
        icon.className = 'note-menu-icon';
        icon.setAttribute('aria-hidden', 'true');
        setIcon(icon, action.icon);
        const label = document.createElement('span');
        label.className = 'note-menu-label';
        label.textContent = action.label;
        item.append(icon, label);
        if (action.hint) {
          const hint = document.createElement('span');
          hint.className = 'note-menu-hint';
          hint.setAttribute('aria-hidden', 'true');
          hint.textContent = action.hint;
          item.appendChild(hint);
        }
        item.addEventListener('click', () => {
          this.close(false);
          action.run();
        });
        item.addEventListener('mousemove', () => item.focus({ preventScroll: true }));
        this.items.push(item);
        this.element.appendChild(item);
      }
    }
    this.element.addEventListener('keydown', this.onKeyDown);
    document.addEventListener('pointerdown', this.onOutside, true);
    document.body.appendChild(this.element);
    this.element.style.position = 'fixed';
    this.element.style.visibility = 'hidden';
    void computePosition(anchor, this.element, {
      strategy: 'fixed',
      placement: 'left-start',
      middleware: [offset(6), flip({ fallbackPlacements: ['bottom-start', 'right-start'] }), shift({ padding: 8 })],
    }).then(({ x, y }) => {
      Object.assign(this.element.style, { left: `${x}px`, top: `${y}px`, visibility: '' });
      this.items[0]?.focus({ preventScroll: true });
    });
  }

  private onKeyDown = (event: KeyboardEvent) => {
    const index = this.items.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const count = this.items.length;
      const next = index < 0 ? 0 : (index + (event.key === 'ArrowDown' ? 1 : count - 1)) % count;
      this.items[next]?.focus();
    } else if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault();
      this.items[event.key === 'Home' ? 0 : this.items.length - 1]?.focus();
    } else if (event.key === 'Escape' || event.key === 'Tab') {
      event.preventDefault();
      this.close(true);
    }
  };

  private onOutside = (event: PointerEvent) => {
    if (!(event.target instanceof Node) || !this.element.contains(event.target)) this.close(false);
  };

  close(refocus: boolean) {
    if (!this.element.isConnected) return;
    document.removeEventListener('pointerdown', this.onOutside, true);
    this.element.remove();
    this.onClose(refocus);
  }
}

class BlockControlsView {
  private readonly controls = document.createElement('div');
  private readonly add = document.createElement('button');
  private readonly handle = document.createElement('button');
  private host: HTMLElement | null = null;
  private blockPos: number | null = null;
  private menu: BlockMenu | null = null;

  constructor(
    private readonly view: EditorView,
    private readonly editor: Editor,
  ) {
    this.controls.className = 'block-controls';
    this.controls.hidden = true;
    this.controls.contentEditable = 'false';
    this.add.type = 'button';
    this.add.className = 'block-add-button';
    this.add.textContent = '+';
    this.add.title = '클릭해서 아래에 블록 추가';
    this.add.setAttribute('aria-label', '아래에 블록 추가');
    this.handle.type = 'button';
    this.handle.className = 'block-drag-handle';
    this.handle.draggable = true;
    this.handle.textContent = '⋮⋮';
    this.handle.title = '끌어서 옮기기, 클릭해서 메뉴 열기';
    this.handle.setAttribute('aria-label', '블록 메뉴 (끌어서 옮기기)');
    this.handle.setAttribute('aria-haspopup', 'menu');
    this.controls.append(this.add, this.handle);
    // Keep the editor's selection: the "+" acts on the hovered block, not on where focus would move.
    this.add.addEventListener('mousedown', event => event.preventDefault());
    this.add.addEventListener('click', this.onAdd);
    this.handle.addEventListener('dragstart', this.onDragStart);
    this.handle.addEventListener('dragend', this.onDragEnd);
    this.handle.addEventListener('click', this.onHandleClick);
    view.dom.addEventListener('keydown', this.hide);
    this.mount();
  }

  /**
   * Attaches to the element that owns the gutter: the nearest `[data-block-drag-host]`, which must be positioned
   * because the controls are placed absolutely inside it. The view can be built before it is in the page, so the host
   * is resolved again on every update.
   */
  private mount() {
    const host = this.view.dom.closest<HTMLElement>('[data-block-drag-host]') ?? this.view.dom.parentElement;
    if (host === this.host) return;
    this.unmount();
    this.host = host;
    if (!host) return;
    host.addEventListener('mousemove', this.onMouseMove);
    host.addEventListener('mouseleave', this.hide);
    host.appendChild(this.controls);
  }

  private unmount() {
    this.host?.removeEventListener('mousemove', this.onMouseMove);
    this.host?.removeEventListener('mouseleave', this.hide);
    this.controls.remove();
  }

  update(view: EditorView, previous: EditorState) {
    this.mount();
    // A remembered position is only valid for the document it was read from.
    if (!previous.doc.eq(view.state.doc)) {
      this.blockPos = null;
      this.hide();
      this.menu?.close(false);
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
    if (this.menu || !this.view.editable || (event.target instanceof Node && this.controls.contains(event.target))) return;
    const block = this.blockAt(event);
    if (!block || block.classList.contains('note-pending')) return;
    const inside = this.view.posAtDOM(block, 0);
    const $pos = this.view.state.doc.resolve(inside);
    this.blockPos = $pos.depth >= 1 ? $pos.before(1) : inside;
    if (!this.host) return;
    // Centre the controls on the block's first line, as Notion does (a heading's line is taller than a paragraph's).
    // They are measured visible: a hidden element has no height.
    this.controls.hidden = false;
    const style = getComputedStyle(block);
    const lineHeight = parseFloat(style.lineHeight) || this.controls.offsetHeight;
    const lineOffset = Math.max(0, (lineHeight - this.controls.offsetHeight) / 2) + (parseFloat(style.paddingTop) || 0);
    const top = block.getBoundingClientRect().top - this.host.getBoundingClientRect().top - this.host.clientTop + this.host.scrollTop;
    this.controls.style.top = `${top + lineOffset}px`;
  };

  private hide = () => {
    if (!this.menu) this.controls.hidden = true;
  };

  private select(): NodeSelection | null {
    const { state } = this.view;
    if (this.blockPos === null || !state.doc.nodeAt(this.blockPos)) return null;
    const selection = NodeSelection.create(state.doc, this.blockPos);
    this.view.dispatch(state.tr.setSelection(selection));
    return selection;
  }

  /** "+": an empty paragraph below the block (or the block itself when it is an empty paragraph), starting with '/'. */
  private onAdd = () => {
    const { state } = this.view;
    const pos = this.blockPos;
    const node = pos === null ? null : state.doc.nodeAt(pos);
    if (pos === null || !node) return;
    const tr = state.tr;
    let cursor: number;
    if (node.type.name === 'paragraph' && node.content.size === 0) {
      cursor = pos + 1;
    } else {
      const after = pos + node.nodeSize;
      tr.insert(after, state.schema.nodes.paragraph.create());
      cursor = after + 1;
    }
    tr.setSelection(TextSelection.create(tr.doc, cursor)).insertText('/', cursor);
    this.view.dispatch(tr.scrollIntoView());
    this.view.focus();
    this.hide();
  };

  private onHandleClick = () => {
    const selection = this.select();
    if (!selection) return;
    const pos = selection.from;
    const type = selection.node.type.name;
    const run = (action: () => void) => () => {
      action();
      this.editor.commands.focus();
    };
    const sections: { title?: string; actions: MenuAction[] }[] = [
      {
        actions: [
          { label: '삭제', icon: 'trash', hint: 'Del', danger: true, run: run(() => deleteBlockAt(pos)(this.view.state, this.view.dispatch)) },
          { label: '복제', icon: 'copy', hint: `${MOD}D`, run: run(() => duplicateBlockAt(pos)(this.view.state, this.view.dispatch)) },
          { label: '위로 이동', icon: '↑', hint: `${MOD}⇧↑`, run: run(() => moveBlock(-1)(this.view.state, this.view.dispatch)) },
          { label: '아래로 이동', icon: '↓', hint: `${MOD}⇧↓`, run: run(() => moveBlock(1)(this.view.state, this.view.dispatch)) },
        ],
      },
    ];
    if (canConvertBlock(type)) {
      sections.push({
        title: '전환',
        actions: BLOCK_KINDS.map(kind => ({ label: kind.label, icon: kind.icon, run: run(() => convertBlockAt(this.editor, pos, kind.kind)) })),
      });
    }
    this.handle.setAttribute('aria-expanded', 'true');
    this.menu = new BlockMenu(this.handle, sections, refocus => {
      this.menu = null;
      this.handle.setAttribute('aria-expanded', 'false');
      this.controls.hidden = true;
      if (refocus) this.view.focus();
    });
  };

  private onDragStart = (event: DragEvent) => {
    this.menu?.close(false);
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
    this.menu?.close(false);
    this.unmount();
    this.view.dom.removeEventListener('keydown', this.hide);
  }
}

export const BlockControls = Extension.create({
  name: 'blockControls',

  addKeyboardShortcuts() {
    const run = (command: typeof duplicateBlock) => () => command(this.editor.state, this.editor.view.dispatch);
    return {
      'Mod-Shift-ArrowUp': run(moveBlock(-1)),
      'Mod-Shift-ArrowDown': run(moveBlock(1)),
      'Mod-d': run(duplicateBlock),
    };
  },

  addProseMirrorPlugins() {
    const editor = this.editor;
    return [
      new Plugin({
        key,
        view: view => new BlockControlsView(view, editor),
        props: {
          /*
           * Moves the block itself instead of letting ProseMirror re-insert the dragged slice. The slice passes through
           * UniqueID's paste filter, which can strip the block IDs (observed after an earlier paste), and a moved block
           * must keep its ID.
           */
          handleDrop(view, event) {
            const from = key.getState(view.state);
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
