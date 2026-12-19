import { notFound } from 'next/navigation';

import { PageView } from '@/features/pages/components/page-view';

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const pageId = Number(id);
  if (!Number.isInteger(pageId) || pageId <= 0) notFound();
  return <PageView pageId={pageId} />;
}
