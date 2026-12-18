import { type Editor, Extension, type Range } from '@tiptap/core';
import { PluginKey } from '@tiptap/pm/state';
import { Suggestion, type SuggestionProps } from '@tiptap/suggestion';

type SlashItem = { label: string; keywords: string; run: (editor: Editor) => void };

/** Reads a local image into a data: URL. Spike only: the real editor uploads to page_attachments and stores the ID. */
function pickImage(editor: Editor) {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = 'image/*';
  input.onchange = () => {
    const picked = input.files?.[0];
    if (!picked) return;
    const reader = new FileReader();
    reader.onload = () =>
      editor
        .chain()
        .focus()
        .setImage({ src: String(reader.result), alt: picked.name })
        .run();
    reader.readAsDataURL(picked);
  };
  input.click();
}

const ITEMS: SlashItem[] = [
  { label: '본문', keywords: 'text paragraph 문단', run: editor => editor.chain().focus().setParagraph().run() },
  { label: '제목 1', keywords: 'h1 heading 제목', run: editor => editor.chain().focus().setHeading({ level: 1 }).run() },
  { label: '제목 2', keywords: 'h2 heading 제목', run: editor => editor.chain().focus().setHeading({ level: 2 }).run() },
  { label: '제목 3', keywords: 'h3 heading 제목', run: editor => editor.chain().focus().setHeading({ level: 3 }).run() },
  { label: '글머리 목록', keywords: 'bullet list ul 목록', run: editor => editor.chain().focus().toggleBulletList().run() },
  { label: '번호 목록', keywords: 'ordered list ol 목록', run: editor => editor.chain().focus().toggleOrderedList().run() },
  { label: '체크 목록', keywords: 'todo task check 할 일', run: editor => editor.chain().focus().toggleTaskList().run() },
  { label: '인용', keywords: 'quote blockquote', run: editor => editor.chain().focus().setBlockquote().run() },
  { label: '구분선', keywords: 'hr divider line', run: editor => editor.chain().focus().setHorizontalRule().run() },
  { label: '코드 블록', keywords: 'code 코드', run: editor => editor.chain().focus().setCodeBlock().run() },
  { label: '콜아웃', keywords: 'callout note 알림', run: editor => editor.chain().focus().setCallout('note').run() },
  { label: '토글', keywords: 'toggle details 접기', run: editor => editor.chain().focus().setDetails().run() },
  { label: '표', keywords: 'table 표', run: editor => editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run() },
  { label: '이미지', keywords: 'image picture 사진', run: pickImage },
  {
    label: '멘션 (예시)',
    keywords: 'mention 목표',
    run: editor =>
      editor
        .chain()
        .focus()
        .insertContent({ type: 'recordMention', attrs: { table: 'goals', id: 1, label: '예시 목표' } })
        .run(),
  },
];

/** Plain DOM list: the menu has no state worth a React tree, and Suggestion positions the element itself. */
function menu() {
  const element = document.createElement('div');
  element.className = 'slash-menu';
  element.setAttribute('role', 'listbox');
  element.id = 'slash-menu';
  element.setAttribute('aria-label', '블록 종류');
  let props: SuggestionProps<SlashItem, SlashItem> | null = null;
  let selected = 0;
  let unmount: (() => void) | undefined;

  const draw = () => {
    element.replaceChildren();
    if (!props?.items.length) {
      const none = document.createElement('div');
      none.className = 'slash-menu-empty';
      none.textContent = '일치하는 블록이 없습니다';
      element.appendChild(none);
      props?.editor.view.dom.removeAttribute('aria-activedescendant');
      return;
    }
    props.items.forEach((item, index) => {
      const option = document.createElement('button');
      option.type = 'button';
      option.setAttribute('role', 'option');
      option.id = `slash-menu-option-${index}`;
      option.setAttribute('aria-selected', String(index === selected));
      option.textContent = item.label;
      // mousedown, not click: a click would first blur the editor and close the menu.
      option.addEventListener('mousedown', event => {
        event.preventDefault();
        props?.command(item);
      });
      element.appendChild(option);
    });
    // Focus stays in the editor, so the editor element is what tells assistive technology which option is current.
    props.editor.view.dom.setAttribute('aria-controls', element.id);
    props.editor.view.dom.setAttribute('aria-activedescendant', `slash-menu-option-${selected}`);
    element.children[selected]?.scrollIntoView({ block: 'nearest' });
  };

  return {
    onStart(next: SuggestionProps<SlashItem, SlashItem>) {
      props = next;
      selected = 0;
      draw();
      unmount = next.mount(element);
    },
    onUpdate(next: SuggestionProps<SlashItem, SlashItem>) {
      props = next;
      selected = Math.min(selected, Math.max(next.items.length - 1, 0));
      draw();
    },
    onKeyDown({ event }: { event: KeyboardEvent }) {
      // While an IME is composing, Enter and arrows belong to the IME.
      if (!props || event.isComposing) return false;
      const count = props.items.length;
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        if (count) selected = (selected + (event.key === 'ArrowDown' ? 1 : count - 1)) % count;
        draw();
        return true;
      }
      if (event.key === 'Enter' && count) {
        props.command(props.items[selected]);
        return true;
      }
      return false;
    },
    onExit() {
      unmount?.();
      props?.editor.view.dom.removeAttribute('aria-controls');
      props?.editor.view.dom.removeAttribute('aria-activedescendant');
      props = null;
    },
  };
}

export const SlashMenu = Extension.create({
  name: 'slashMenu',
  addProseMirrorPlugins() {
    return [
      Suggestion<SlashItem, SlashItem>({
        editor: this.editor,
        pluginKey: new PluginKey('slashMenu'),
        char: '/',
        items: ({ query }) => {
          const needle = query.trim().toLowerCase();
          return ITEMS.filter(item => !needle || item.label.toLowerCase().includes(needle) || item.keywords.includes(needle));
        },
        command: ({ editor, range, props }: { editor: Editor; range: Range; props: SlashItem }) => {
          editor.chain().focus().deleteRange(range).run();
          props.run(editor);
        },
        render: menu,
      }),
    ];
  },
});
