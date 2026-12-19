import { describe, expect, it } from 'vitest';

import { type PageSummary } from '@/api-client/model';

import { ancestors, buildTree, dropTarget, inSidebarTree } from './tree';

const page = (id: number, parent_id: number | null, position: number, extra: Partial<PageSummary> = {}): PageSummary => ({
  id,
  parent_id,
  position,
  title: `p${id}`,
  icon: null,
  kind: 'note',
  record_date: null,
  status: null,
  tags: [],
  goal_id: null,
  project_id: null,
  application_id: null,
  decision_id: null,
  version: 1,
  trashed_at: null,
  favorited_at: null,
  sharing_enabled: false,
  categories: [],
  index_status: 'ready',
  created_at: '2026-12-19T00:00:00Z',
  updated_at: '2026-12-19T00:00:00Z',
  ...extra,
});

const pages = [page(1, null, 0), page(2, null, 1), page(3, 1, 1), page(4, 1, 0), page(5, 4, 0)];

describe('buildTree', () => {
  it('nests by parent and orders by position', () => {
    const tree = buildTree(pages);
    expect(tree.map(n => n.page.id)).toEqual([1, 2]);
    expect(tree[0].children.map(n => n.page.id)).toEqual([4, 3]);
    expect(tree[0].children[0].children.map(n => n.page.id)).toEqual([5]);
  });

  it('turns pages whose parent is missing into roots', () => {
    expect(buildTree([page(7, 99, 0)]).map(n => n.page.id)).toEqual([7]);
  });
});

describe('ancestors', () => {
  it('returns the chain from the root', () => {
    expect(ancestors(pages, 5).map(p => p.id)).toEqual([1, 4, 5]);
  });
});

describe('dropTarget', () => {
  it('computes index among siblings without the dragged page', () => {
    expect(dropTarget(pages, 2, 4, 'before')).toEqual({ parentId: 1, index: 0 });
    expect(dropTarget(pages, 2, 4, 'after')).toEqual({ parentId: 1, index: 1 });
    expect(dropTarget(pages, 4, 3, 'after')).toEqual({ parentId: 1, index: 1 });
    expect(dropTarget(pages, 2, 3, 'inside')).toEqual({ parentId: 3, index: 0 });
  });

  it('refuses drops into itself or its subtree', () => {
    expect(dropTarget(pages, 1, 1, 'inside')).toBeNull();
    expect(dropTarget(pages, 1, 5, 'before')).toBeNull();
  });
});

describe('inSidebarTree', () => {
  it('hides root journals only', () => {
    expect(inSidebarTree(page(1, null, 0, { kind: 'journal' }))).toBe(false);
    expect(inSidebarTree(page(1, 3, 0, { kind: 'journal' }))).toBe(true);
  });
});
