/**
 * Link rules shared by the markdown importer, the paste filter and the link input. The server checks stored documents
 * again; these keep the editor from ever holding a link it would refuse.
 */

/** Schemes a stored link may use. Anything else (javascript:, data:, vbscript:, file:) loses the link and keeps its text. */
const SAFE_HREF = /^(https?:|mailto:|tel:|\/|#|\?)/i;

export function isSafeHref(href: unknown): boolean {
  return typeof href === 'string' && SAFE_HREF.test(href.trim());
}

/** Schemes a person may type into the link input. */
const TYPED_SCHEMES = new Set(['http:', 'https:', 'mailto:']);

export type LinkInput = { kind: 'remove' } | { kind: 'link'; href: string } | { kind: 'invalid'; message: string };

/**
 * Reads what was typed into the link box. An empty box removes the link; a bare address gets https:// and a bare
 * e-mail address gets mailto:. Only http, https and mailto are accepted.
 */
export function readLinkInput(raw: string): LinkInput {
  const value = raw.trim();
  if (!value) return { kind: 'remove' };
  if (/\s/.test(value)) return { kind: 'invalid', message: '주소에는 공백을 넣을 수 없습니다.' };
  const scheme = /^([a-z][a-z0-9+.-]*:)/i.exec(value)?.[1]?.toLowerCase();
  if (scheme && !/^(localhost|[a-z0-9-]+(\.[a-z0-9-]+)+):\d+(\/|$)/i.test(value)) {
    if (!TYPED_SCHEMES.has(scheme)) return { kind: 'invalid', message: 'http, https, mailto 주소만 넣을 수 있습니다.' };
    if (scheme !== 'mailto:' && !/^https?:\/\/[^/?#]+/i.test(value)) return { kind: 'invalid', message: '주소 형식이 올바르지 않습니다.' };
    return { kind: 'link', href: value };
  }
  if (/^[^@/]+@[^@/]+\.[^@/]+$/.test(value)) return { kind: 'link', href: `mailto:${value}` };
  if (/^[^/?#]+\.[^/?#]+/.test(value) || /^localhost(:\d+)?(\/|$)/i.test(value)) return { kind: 'link', href: `https://${value}` };
  return { kind: 'invalid', message: '주소 형식이 올바르지 않습니다.' };
}
