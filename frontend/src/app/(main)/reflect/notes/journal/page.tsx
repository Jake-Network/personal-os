import type { Metadata } from 'next';

import { JournalCalendar } from '@/features/pages/components/journal-calendar';

export const metadata: Metadata = { title: '일기' };

export default function Page() {
  return <JournalCalendar />;
}
