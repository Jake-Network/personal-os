import { BookOpen, FileText } from 'lucide-react';

import { type PageSummary } from '@/api-client/model';
import { cn } from '@/lib/utils';

/** The page's emoji, or a quiet fallback glyph by kind. Size follows the surrounding font size. */
export function PageIcon({ page, className }: { page: Pick<PageSummary, 'icon' | 'kind'>; className?: string }) {
  if (page.icon)
    return (
      <span aria-hidden className={cn('inline-flex w-[1.25em] shrink-0 justify-center leading-none', className)}>
        {page.icon}
      </span>
    );
  const Glyph = page.kind === 'journal' ? BookOpen : FileText;
  return (
    <span aria-hidden className={cn('inline-flex w-[1.25em] shrink-0 justify-center text-faint', className)}>
      <Glyph className='size-[1em]' />
    </span>
  );
}
