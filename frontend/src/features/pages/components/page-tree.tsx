'use client';

import { type DragEvent, useState } from 'react';

import { useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';

import { ChevronRight, Copy, MoreHorizontal, Plus, Star, StarOff, Trash2 } from 'lucide-react';

import { duplicatePage, getGetPageQueryKey, movePage, setPageFavorite, trashPage } from '@/api-client/generated/pages/pages';
import { type PageDetail, type PageSummary } from '@/api-client/model';
import { notify } from '@/components/notify';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { cn } from '@/lib/utils';

import { invalidatePageLists, newRequestId, pageErrorMessage, pageHref, untitled } from '../api';
import { useNewPage } from '../hooks/use-new-page';
import { acknowledgePageWrite } from '../hooks/use-page-save';
import { buildTree, type DropPosition, dropTarget, inSidebarTree, type TreeNode } from '../tree';
import { useWorkspace } from './notes-workspace';
import { PageIcon } from './page-icon';

export const DRAG_TYPE = 'application/x-personal-os-page';

/** Page actions shared by the tree row menu and the page's own menu. */
export function usePageActions() {
  const queryClient = useQueryClient();
  return {
    async favorite(page: PageSummary, favorite: boolean) {
      try {
        const result = await setPageFavorite(page.id, { favorite });
        // The page header reads the detail; the version and body are untouched by a favorite, so only the flag moves.
        queryClient.setQueryData<PageDetail>(getGetPageQueryKey(page.id), current =>
          current ? { ...current, favorited_at: result.favorited_at } : current,
        );
        await invalidatePageLists(queryClient);
      } catch (error) {
        notify.error(pageErrorMessage(error));
      }
    },
    async duplicate(page: PageSummary) {
      try {
        const copy = await duplicatePage(page.id, { request_id: newRequestId() });
        await invalidatePageLists(queryClient);
        notify.success('페이지를 복제했습니다.');
        return copy;
      } catch (error) {
        notify.error(pageErrorMessage(error));
      }
    },
    async trash(page: PageSummary) {
      try {
        await trashPage(page.id);
        await invalidatePageLists(queryClient);
        notify.info(`'${untitled(page)}'을(를) 휴지통으로 옮겼습니다.`);
        return true;
      } catch (error) {
        notify.error(pageErrorMessage(error));
        return false;
      }
    },
  };
}

export function PageTree() {
  const { pages } = useWorkspace();
  const visible = pages.filter(inSidebarTree);
  const roots = buildTree(visible);
  if (!roots.length) return <p className='px-3 py-1.5 text-xs text-muted-foreground'>아직 페이지가 없습니다.</p>;
  return (
    <ul role='tree' aria-label='페이지' className='flex flex-col'>
      {roots.map(node => (
        <TreeRow key={node.page.id} node={node} depth={0} />
      ))}
    </ul>
  );
}

function TreeRow({ node, depth }: { node: TreeNode; depth: number }) {
  const { page, children } = node;
  const { pages, currentId, expanded, toggle } = useWorkspace();
  const queryClient = useQueryClient();
  const newPage = useNewPage();
  const actions = usePageActions();
  const [drop, setDrop] = useState<DropPosition | null>(null);
  const open = expanded.has(page.id);
  const active = currentId === page.id;

  const positionOf = (event: DragEvent<HTMLElement>): DropPosition => {
    const rect = event.currentTarget.getBoundingClientRect();
    const y = (event.clientY - rect.top) / rect.height;
    return y < 0.25 ? 'before' : y > 0.75 ? 'after' : 'inside';
  };

  const onDrop = async (event: DragEvent<HTMLElement>) => {
    event.preventDefault();
    const position = positionOf(event);
    setDrop(null);
    const dragged = Number(event.dataTransfer.getData(DRAG_TYPE));
    const target = dropTarget(pages, dragged, page.id, position);
    const draggedPage = pages.find(p => p.id === dragged);
    if (!target || !draggedPage) return;
    try {
      const moved = await movePage(dragged, {
        request_id: newRequestId(),
        expected_version: draggedPage.version,
        parent_id: target.parentId,
        index: target.index,
      });
      // An open editor of the moved page adopts the new version instead of conflicting with this tab's own move.
      acknowledgePageWrite(queryClient, moved, draggedPage.version);
      if (position === 'inside') toggle(page.id, true);
    } catch (error) {
      notify.error(pageErrorMessage(error));
    } finally {
      await invalidatePageLists(queryClient);
    }
  };

  return (
    <li role='treeitem' aria-expanded={children.length ? open : undefined} aria-selected={active}>
      <div
        draggable
        onDragStart={event => {
          event.dataTransfer.setData(DRAG_TYPE, String(page.id));
          event.dataTransfer.effectAllowed = 'move';
        }}
        onDragOver={event => {
          if (!event.dataTransfer.types.includes(DRAG_TYPE)) return;
          event.preventDefault();
          setDrop(positionOf(event));
        }}
        onDragLeave={() => setDrop(null)}
        onDrop={onDrop}
        className={cn(
          'group relative flex h-[30px] items-center gap-1 rounded-md pr-1 text-ui text-foreground/80 hover:bg-foreground/[0.06]',
          active && 'bg-foreground/[0.08] font-medium text-foreground',
          drop === 'inside' && 'bg-primary/15 ring-1 ring-primary/40',
        )}
        style={{ paddingLeft: 4 + depth * 14 }}>
        {drop === 'before' && <span className='pointer-events-none absolute inset-x-1 top-0 h-0.5 rounded bg-primary' />}
        {drop === 'after' && <span className='pointer-events-none absolute inset-x-1 bottom-0 h-0.5 rounded bg-primary' />}
        <button
          type='button'
          aria-label={open ? '접기' : '펼치기'}
          onClick={() => toggle(page.id)}
          className='inline-flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-foreground/10'>
          <ChevronRight className={cn('size-3.5 transition-transform', open && 'rotate-90', !children.length && 'opacity-40')} aria-hidden />
        </button>
        <Link href={pageHref(page.id)} className='flex min-w-0 flex-1 items-center gap-1.5 truncate py-1 focus-visible:outline-none'>
          <PageIcon page={page} />
          <span className='truncate'>{untitled(page)}</span>
        </Link>
        <div className='flex items-center opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100'>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type='button'
                aria-label={`${untitled(page)} 메뉴`}
                className='inline-flex size-6 items-center justify-center rounded text-muted-foreground hover:bg-foreground/10'>
                <MoreHorizontal className='size-4' aria-hidden />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align='start' className='w-48'>
              <DropdownMenuItem onSelect={() => void actions.favorite(page, !page.favorited_at)}>
                {page.favorited_at ? <StarOff /> : <Star />}
                {page.favorited_at ? '즐겨찾기에서 빼기' : '즐겨찾기에 추가'}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => void actions.duplicate(page)}>
                <Copy />
                복제
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem className='text-destructive' onSelect={() => void actions.trash(page)}>
                <Trash2 />
                휴지통으로 이동
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <button
            type='button'
            aria-label={`${untitled(page)} 안에 페이지 추가`}
            onClick={async () => {
              const created = await newPage({ parentId: page.id });
              if (created) toggle(page.id, true);
            }}
            className='inline-flex size-6 items-center justify-center rounded text-muted-foreground hover:bg-foreground/10'>
            <Plus className='size-4' aria-hidden />
          </button>
        </div>
      </div>
      {open &&
        (children.length ? (
          <ul role='group'>
            {children.map(child => (
              <TreeRow key={child.page.id} node={child} depth={depth + 1} />
            ))}
          </ul>
        ) : (
          <p className='py-1 text-xs text-faint' style={{ paddingLeft: 30 + depth * 14 }}>
            하위 페이지 없음
          </p>
        ))}
    </li>
  );
}
