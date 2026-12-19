import { Extension, type Extensions } from '@tiptap/core';
import { UniqueID } from '@tiptap/extension-unique-id';
import { Placeholder } from '@tiptap/extensions';

import { BlockControls } from './block-controls';
import { BLOCK_ID_TYPES, schemaExtensions } from './extensions';
import { createImageUpload } from './image-upload';
import { createMentionMenu } from './mention-menu';
import { createPastePolicy } from './paste-policy';
import { createRecordMentionView } from './record-mention';
import { createSlashMenu } from './slash-menu';
import { type EditorBridge } from './types';

const SLASH_HINT = "'/'를 입력해 명령어 사용";

/**
 * Placeholders like Notion's: empty headings name their level, an empty toggle asks for its title, and an empty
 * paragraph shows the slash hint only where the cursor is (CSS hides it while the editor is not focused, and gives list
 * items, table cells and the empty document their own text).
 */
const placeholder = ({ node, hasAnchor }: { node: { type: { name: string }; attrs: Record<string, unknown> }; hasAnchor: boolean }) => {
  if (node.type.name === 'heading') return `제목 ${String(node.attrs.level ?? 1)}`;
  if (node.type.name === 'detailsSummary') return '토글 제목';
  if (node.type.name === 'paragraph' && hasAnchor) return SLASH_HINT;
  return '';
};

/** The editor's extension list: the page schema plus the editing UI. One list per editor, bound to its bridge. */
export function buildEditorExtensions(bridge: EditorBridge): Extensions {
  const mention = createRecordMentionView(bridge);
  return [
    ...schemaExtensions.map(extension => (extension.name === 'recordMention' ? mention : extension)),
    UniqueID.configure({ types: BLOCK_ID_TYPES }),
    Placeholder.configure({ placeholder, showOnlyCurrent: false, includeChildren: true }),
    createSlashMenu(bridge),
    createMentionMenu(bridge),
    BlockControls,
    createPastePolicy(bridge),
    createImageUpload(bridge),
    Extension.create({
      name: 'linkShortcut',
      addKeyboardShortcuts: () => ({ 'Mod-k': () => bridge.openLink() }),
    }),
  ];
}
