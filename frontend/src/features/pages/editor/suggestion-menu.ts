import { type EditorState } from '@tiptap/pm/state';
import { type SuggestionKeyDownProps, type SuggestionProps } from '@tiptap/suggestion';

import { setIcon } from './icons';

/*
 * The popup list behind the slash menu and the page-mention picker. Plain DOM: Suggestion positions and mounts the
 * element itself, and the list has no state worth a React tree. Focus stays in the editor, so the editor element
 * carries aria-controls / aria-activedescendant for assistive technology.
 */

export interface MenuEntry<T> {
  item: T;
  /** A text glyph (emoji, "H1") or the name of a line icon from icons.ts. */
  icon: string;
  label: string;
  description?: string;
  hint?: string;
}

export interface MenuView<T> {
  sections: { title?: string; entries: MenuEntry<T>[] }[];
  /** Shown instead of the list when there is nothing to pick (no match, loading, failure). */
  message?: string;
  /** Shown above the list when there are entries but part of the search failed. */
  notice?: string;
}

export interface MenuConfig<I, T> {
  id: string;
  label: string;
  view: (props: SuggestionProps<I, T>) => MenuView<T>;
}

/** True inside a code block or inline code, where '/' and '@' are just characters. */
export function inCode(state: EditorState, pos: number): boolean {
  const $pos = state.doc.resolve(pos);
  return Boolean($pos.parent.type.spec.code) || $pos.marks().some(mark => mark.type.name === 'code');
}

export function suggestionMenu<I, T>(config: MenuConfig<I, T>) {
  return () => {
    const element = document.createElement('div');
    element.className = 'note-menu';
    element.id = config.id;
    element.setAttribute('role', 'listbox');
    element.setAttribute('aria-label', config.label);
    let props: SuggestionProps<I, T> | null = null;
    let entries: MenuEntry<T>[] = [];
    let options: HTMLElement[] = [];
    let selected = 0;
    let unmount: (() => void) | undefined;

    const optionId = (index: number) => `${config.id}-option-${index}`;

    const highlight = (scroll: boolean) => {
      options.forEach((option, index) => option.setAttribute('aria-selected', String(index === selected)));
      const dom = props?.editor.view.dom;
      if (!dom) return;
      if (options.length) {
        dom.setAttribute('aria-controls', config.id);
        dom.setAttribute('aria-activedescendant', optionId(selected));
        if (scroll) options[selected]?.scrollIntoView({ block: 'nearest' });
      } else dom.removeAttribute('aria-activedescendant');
    };

    const draw = () => {
      if (!props) return;
      const view = config.view(props);
      element.replaceChildren();
      entries = view.sections.flatMap(section => section.entries);
      options = [];
      selected = Math.min(selected, Math.max(entries.length - 1, 0));
      if (!entries.length || view.notice) {
        const message = document.createElement('div');
        message.className = 'note-menu-message';
        message.textContent = (entries.length ? view.notice : view.message) ?? '';
        element.appendChild(message);
      }
      view.sections.forEach((section, sectionIndex) => {
        if (!section.entries.length) return;
        const group = document.createElement('div');
        group.setAttribute('role', 'group');
        if (section.title) {
          const title = document.createElement('div');
          title.className = 'note-menu-title';
          title.id = `${config.id}-group-${sectionIndex}`;
          title.textContent = section.title;
          title.setAttribute('aria-hidden', 'true');
          group.setAttribute('aria-labelledby', title.id);
          group.appendChild(title);
        }
        for (const entry of section.entries) {
          const index = options.length;
          const option = document.createElement('div');
          option.className = 'note-menu-option';
          option.id = optionId(index);
          option.setAttribute('role', 'option');
          option.setAttribute('aria-label', entry.label);
          const icon = document.createElement('span');
          icon.className = 'note-menu-icon';
          icon.setAttribute('aria-hidden', 'true');
          setIcon(icon, entry.icon);
          const text = document.createElement('span');
          text.className = 'note-menu-text';
          const label = document.createElement('span');
          label.className = 'note-menu-label';
          label.textContent = entry.label;
          text.appendChild(label);
          if (entry.description) {
            const description = document.createElement('span');
            description.className = 'note-menu-description';
            description.id = `${option.id}-description`;
            description.textContent = entry.description;
            option.setAttribute('aria-describedby', description.id);
            text.appendChild(description);
          }
          option.append(icon, text);
          if (entry.hint) {
            const hint = document.createElement('span');
            hint.className = 'note-menu-hint';
            hint.setAttribute('aria-hidden', 'true');
            hint.textContent = entry.hint;
            option.appendChild(hint);
          }
          // mousedown, not click: a click would first blur the editor and close the menu.
          option.addEventListener('mousedown', event => {
            event.preventDefault();
            props?.command(entry.item);
          });
          option.addEventListener('mousemove', () => {
            if (selected === index) return;
            selected = index;
            highlight(false);
          });
          group.appendChild(option);
          options.push(option);
        }
        element.appendChild(group);
      });
      highlight(true);
    };

    return {
      onStart(next: SuggestionProps<I, T>) {
        props = next;
        selected = 0;
        draw();
        unmount = next.mount(element);
      },
      onUpdate(next: SuggestionProps<I, T>) {
        const queryChanged = next.query !== props?.query;
        props = next;
        if (queryChanged) selected = 0;
        draw();
      },
      onKeyDown({ event }: SuggestionKeyDownProps) {
        // While an IME is composing, Enter and the arrows belong to the IME.
        if (!props || event.isComposing) return false;
        const count = entries.length;
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          if (count) selected = (selected + (event.key === 'ArrowDown' ? 1 : count - 1)) % count;
          highlight(true);
          return true;
        }
        if ((event.key === 'Enter' || event.key === 'Tab') && count) {
          props.command(entries[selected].item);
          return true;
        }
        return false;
      },
      onExit() {
        unmount?.();
        unmount = undefined;
        props?.editor.view.dom.removeAttribute('aria-controls');
        props?.editor.view.dom.removeAttribute('aria-activedescendant');
        props = null;
      },
    };
  };
}
