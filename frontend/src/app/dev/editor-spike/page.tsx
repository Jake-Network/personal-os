import type { Metadata } from 'next';
import { notFound } from 'next/navigation';

import { EditorDevHarness } from '@/features/pages/editor/dev-harness';

export const metadata: Metadata = { title: '편집기 개발 화면' };

/** Development harness for the page editor. Only `next dev` shows it; a production build renders the not-found page here instead. */
export default function EditorSpikePage() {
  if (process.env.NODE_ENV !== 'development') notFound();
  return <EditorDevHarness />;
}
