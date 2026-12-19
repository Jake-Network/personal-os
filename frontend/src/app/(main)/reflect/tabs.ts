import { type PageTab } from '@/components/page-tabs';

/** Screens of the 기록·회고 area. The notes workspace has its own full-width layout but shows the same tabs. */
export const REFLECT_TABS: PageTab[] = [
  { href: '/reflect/notes', label: '노트·일기' },
  { href: '/reflect', label: '결정 기록', end: true },
  { href: '/reflect/reviews', label: '기간 회고' },
  { href: '/reflect/playbooks', label: '플레이북' },
];
