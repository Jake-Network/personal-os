import { mergeAttributes, Node } from '@tiptap/core';

import { inListItem } from './markdown-fixes';

/*
 * Image block. The document stores only the attachment ID; the address is derived from it on render, so a stored page
 * can never point the browser at another server (decided for D1: attachments live in page_attachments).
 */

const ATTACHMENT_SRC = /^\/api\/pages\/attachments\/(\d+)\/content$/;
const MAX_ID = 2 ** 31 - 1;

export const attachmentSrc = (attachmentId: number) => `/api/pages/attachments/${attachmentId}/content`;

export const isAttachmentId = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= MAX_ID;

/** The attachment ID of an address in exactly the derived form, or null. Markdown and stored data use this. */
export function attachmentIdFromSrc(src: unknown): number | null {
  if (typeof src !== 'string') return null;
  const match = ATTACHMENT_SRC.exec(src);
  const id = match ? Number(match[1]) : NaN;
  return isAttachmentId(id) ? id : null;
}

/**
 * Pasted HTML: also accepts this app's own absolute address, which a browser writes when an image is copied from a
 * page. Any other image (another site, data:, blob:) is not an attachment and is dropped.
 */
function attachmentIdFromElement(element: HTMLElement): number | null {
  const src = element.getAttribute('src') ?? '';
  const origin = typeof window === 'undefined' ? null : window.location.origin;
  return attachmentIdFromSrc(origin && src.startsWith(`${origin}/`) ? src.slice(origin.length) : src);
}

const escapeAlt = (alt: unknown) =>
  String(alt ?? '')
    .replace(/\s*\n\s*/g, ' ')
    .replace(/[\\[\]]/g, '\\$&');
const escapeTitle = (title: unknown) => String(title ?? '').replace(/[\\"]/g, '\\$&');

/** Marks an image the importer dropped; fromMarkdown removes it (and keeps the alt text, when there is any). */
/** Adds the attachment IDs of every image in a stored document to `into`. */
export function collectAttachments(doc: { type?: string; attrs?: Record<string, unknown>; content?: unknown[] } | null, into: Set<number>) {
  if (!doc || typeof doc !== 'object') return;
  const id = doc.attrs?.attachmentId;
  if (doc.type === 'image' && isAttachmentId(id)) into.add(id);
  if (Array.isArray(doc.content)) doc.content.forEach(child => collectAttachments(child as typeof doc, into));
}

export const DROPPED_IMAGE = '\u0000dropped-image\u0000';

export const PageImage = Node.create({
  name: 'image',
  group: 'block',
  atom: true,
  draggable: true,

  addAttributes() {
    return {
      attachmentId: {
        default: null,
        parseHTML: element => attachmentIdFromElement(element),
        renderHTML: () => ({}),
      },
      alt: { default: null },
      title: { default: null },
    };
  },

  parseHTML() {
    return [{ tag: 'img[src]', getAttrs: element => (attachmentIdFromElement(element) === null ? false : null) }];
  },

  renderHTML({ node, HTMLAttributes }) {
    const id = node.attrs.attachmentId;
    return [
      'img',
      mergeAttributes(HTMLAttributes, {
        src: isAttachmentId(id) ? attachmentSrc(id) : null,
        'data-attachment-id': isAttachmentId(id) ? id : null,
        loading: 'lazy',
      }),
    ];
  },

  renderText: ({ node }) => String(node.attrs.alt ?? ''),

  parseMarkdown: (token, helpers) => {
    const attachmentId = attachmentIdFromSrc(token.href);
    if (attachmentId === null) return helpers.createTextNode(token.text ? token.text : DROPPED_IMAGE);
    return helpers.createNode('image', { attachmentId, alt: token.text || null, title: token.title || null });
  },

  renderMarkdown: (node, _helpers, ctx) => {
    const id = node.attrs?.attachmentId;
    // Not an attachment: there is no address to write, so only the description survives.
    if (!isAttachmentId(id)) return escapeAlt(node.attrs?.alt);
    const title = escapeTitle(node.attrs?.title);
    const src = attachmentSrc(id);
    return inListItem(ctx) + (title ? `![${escapeAlt(node.attrs?.alt)}](${src} "${title}")` : `![${escapeAlt(node.attrs?.alt)}](${src})`);
  },
});
