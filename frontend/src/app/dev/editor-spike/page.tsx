import type { Metadata } from 'next';
import { notFound } from 'next/navigation';

import { EditorSpike } from '@/features/notes-spike/editor-spike';

export const metadata: Metadata = { title: '편집기 스파이크' };

/** Phase 0 spike route. Only `next dev` shows the editor; a production build renders the not-found page here instead. */
export default function EditorSpikePage() {
  if (process.env.NODE_ENV !== 'development') notFound();
  return <EditorSpike />;
}
