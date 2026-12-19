import { type PageSummary } from '@/api-client/model';

export interface TreeNode {
  page: PageSummary;
  children: TreeNode[];
}

/** Pages the sidebar tree shows: journals live in the journal view unless they have been nested somewhere. */
export const inSidebarTree = (page: PageSummary) => !(page.kind === 'journal' && page.parent_id === null);

/** Builds the tree from the flat list (server order: parent, position, id). Orphans (parent filtered out) become roots. */
export function buildTree(pages: PageSummary[]): TreeNode[] {
  const nodes = new Map<number, TreeNode>(pages.map(page => [page.id, { page, children: [] }]));
  const roots: TreeNode[] = [];
  for (const page of pages) {
    const node = nodes.get(page.id)!;
    const parent = page.parent_id === null ? undefined : nodes.get(page.parent_id);
    (parent ? parent.children : roots).push(node);
  }
  const sort = (list: TreeNode[]) => {
    list.sort((a, b) => a.page.position - b.page.position || a.page.id - b.page.id);
    list.forEach(n => sort(n.children));
  };
  sort(roots);
  return roots;
}

/** The chain from the root down to the page (inclusive). Missing ancestors stop the chain. */
export function ancestors(pages: PageSummary[], pageId: number): PageSummary[] {
  const byId = new Map(pages.map(p => [p.id, p]));
  const chain: PageSummary[] = [];
  const seen = new Set<number>();
  let current = byId.get(pageId);
  while (current && !seen.has(current.id)) {
    chain.unshift(current);
    seen.add(current.id);
    current = current.parent_id === null ? undefined : byId.get(current.parent_id);
  }
  return chain;
}

export function isDescendant(pages: PageSummary[], ancestorId: number, pageId: number): boolean {
  return ancestors(pages, pageId).some(p => p.id === ancestorId && p.id !== pageId);
}

export type DropPosition = 'before' | 'after' | 'inside';

/**
 * Where a dragged page lands: the new parent and its index among the new siblings with the dragged page removed
 * (the server's move contract). Returns null for a drop onto itself or into its own subtree.
 */
export function dropTarget(
  pages: PageSummary[],
  dragged: number,
  target: number,
  position: DropPosition,
): { parentId: number | null; index: number } | null {
  if (dragged === target || isDescendant(pages, dragged, target)) return null;
  const targetPage = pages.find(p => p.id === target);
  if (!targetPage) return null;
  const siblingsOf = (parentId: number | null) =>
    pages.filter(p => p.parent_id === parentId && p.id !== dragged && p.trashed_at === null).sort((a, b) => a.position - b.position || a.id - b.id);
  if (position === 'inside') return { parentId: target, index: siblingsOf(target).length };
  const siblings = siblingsOf(targetPage.parent_id);
  const at = siblings.findIndex(p => p.id === target);
  return { parentId: targetPage.parent_id, index: position === 'before' ? at : at + 1 };
}
