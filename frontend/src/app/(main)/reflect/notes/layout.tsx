import type { Metadata } from 'next';

import { NotesWorkspace } from '@/features/pages/components/notes-workspace';

import { REFLECT_TABS } from '../tabs';

export const metadata: Metadata = { title: '노트·일기' };

// The workspace (sidebar tree, quick find, expanded folders) lives in the layout so moving between pages keeps it.
export default function NotesLayout({ children }: { children: React.ReactNode }) {
  return <NotesWorkspace tabs={REFLECT_TABS}>{children}</NotesWorkspace>;
}
