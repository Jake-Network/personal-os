'use client';

import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useState } from 'react';

import { usePathname } from 'next/navigation';

import { PanelLeft } from 'lucide-react';

import { useGetPageTree } from '@/api-client/generated/pages/pages';
import { type PageSummary } from '@/api-client/model';
import { type PageTab, PageTabs } from '@/components/page-tabs';
import { Button } from '@/components/ui/button';
import { Sheet, SheetContent, SheetTitle } from '@/components/ui/sheet';
import { cn } from '@/lib/utils';

import { ancestors } from '../tree';
import { PageSidebar } from './page-sidebar';
import { QuickFind } from './quick-find';

interface Workspace {
  pages: PageSummary[];
  loading: boolean;
  currentId: number | null;
  expanded: Set<number>;
  toggle: (id: number, open?: boolean) => void;
  openQuickFind: () => void;
  /** Current title and icon per page (`pages:<id>`), for live mention chips. */
  titles: Record<string, string>;
  icons: Record<string, string | null>;
}

const WorkspaceContext = createContext<Workspace | null>(null);

export function useWorkspace(): Workspace {
  const value = useContext(WorkspaceContext);
  if (!value) throw new Error('useWorkspace must be used inside NotesWorkspace');
  return value;
}

/** Notion-like shell: page tree on the left, the open page or view on the right. */
export function NotesWorkspace({ tabs, children }: { tabs: PageTab[]; children: ReactNode }) {
  const pathname = usePathname();
  const match = /^\/reflect\/notes\/(\d+)/.exec(pathname);
  const currentId = match ? Number(match[1]) : null;
  const tree = useGetPageTree();
  const pages = useMemo(() => tree.data ?? [], [tree.data]);
  const [expanded, setExpanded] = useState<Set<number>>(() => new Set());
  const [quickFind, setQuickFind] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(false);

  const toggle = useCallback((id: number, open?: boolean) => {
    setExpanded(prev => {
      const next = new Set(prev);
      if (open ?? !next.has(id)) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);

  // Reveal the open page in the tree once per page (adjusting state during render, not in an effect).
  const [revealed, setRevealed] = useState<string | null>(null);
  const revealKey = currentId === null || !pages.length ? null : `${currentId}:${pages.length}`;
  if (revealKey !== revealed) {
    setRevealed(revealKey);
    const chain = currentId === null ? [] : ancestors(pages, currentId).slice(0, -1);
    if (chain.some(p => !expanded.has(p.id))) setExpanded(prev => new Set([...prev, ...chain.map(p => p.id)]));
  }

  const [lastPath, setLastPath] = useState(pathname);
  if (pathname !== lastPath) {
    setLastPath(pathname);
    setMobileOpen(false);
  }

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return;
      const key = event.key.toLowerCase();
      // Mod-K inside the editor is the link shortcut; Mod-P works everywhere (like Notion).
      const inEditor = event.target instanceof Element && !!event.target.closest('.ProseMirror');
      if (key === 'p' || (key === 'k' && !inEditor)) {
        event.preventDefault();
        setQuickFind(true);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const titles = useMemo(() => Object.fromEntries(pages.map(p => [`pages:${p.id}`, p.title || '제목 없음'])), [pages]);
  const icons = useMemo(() => Object.fromEntries(pages.map(p => [`pages:${p.id}`, p.icon])), [pages]);
  const value = useMemo<Workspace>(
    () => ({ pages, loading: tree.isLoading, currentId, expanded, toggle, openQuickFind: () => setQuickFind(true), titles, icons }),
    [pages, tree.isLoading, currentId, expanded, toggle, titles, icons],
  );

  return (
    <WorkspaceContext.Provider value={value}>
      <div className='flex h-full min-h-0 flex-col'>
        <div className='flex items-center gap-1 px-4 pt-3 md:px-6'>
          <Button variant='ghost' size='icon-sm' className='md:hidden' aria-label='페이지 목록 열기' onClick={() => setMobileOpen(true)}>
            <PanelLeft />
          </Button>
          <Button
            variant='ghost'
            size='icon-sm'
            className='hidden md:inline-flex'
            aria-label={collapsed ? '페이지 목록 펼치기' : '페이지 목록 접기'}
            aria-pressed={!collapsed}
            onClick={() => setCollapsed(c => !c)}>
            <PanelLeft />
          </Button>
          <PageTabs tabs={tabs} className='mx-0 mb-0 flex-1 border-b-0 px-0 md:mx-0' />
        </div>
        <div className={cn('grid min-h-0 flex-1 border-t', collapsed ? 'md:grid-cols-1' : 'md:grid-cols-[248px_minmax(0,1fr)]')}>
          {!collapsed && (
            <aside className='hidden min-h-0 border-r bg-muted/40 md:block'>
              <PageSidebar />
            </aside>
          )}
          <div className='min-h-0 min-w-0 overflow-y-auto' id='notes-canvas'>
            {children}
          </div>
        </div>
      </div>
      <Sheet open={mobileOpen} onOpenChange={setMobileOpen}>
        <SheetContent side='left' className='w-[300px] p-0 md:hidden' closeButton={false}>
          <SheetTitle className='sr-only'>페이지 목록</SheetTitle>
          <PageSidebar />
        </SheetContent>
      </Sheet>
      <QuickFind open={quickFind} onOpenChange={setQuickFind} />
    </WorkspaceContext.Provider>
  );
}
