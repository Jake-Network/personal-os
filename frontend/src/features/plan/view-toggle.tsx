'use client';

import { useEffect, useState } from 'react';

import { CalendarDays, Columns3, List } from 'lucide-react';

import { SegmentedControl } from '@/components/toggle-group';

export type ViewMode = 'list' | 'calendar' | 'board';

/** List or calendar (and a status board where the screen has one) for one record type; remembered per screen. */
export function ViewToggle({ value, onChange, board = false }: { value: ViewMode; onChange: (v: ViewMode) => void; board?: boolean }) {
  return (
    <SegmentedControl
      label='보기 방식'
      value={value}
      onChange={onChange}
      options={[
        { value: 'list', label: '목록', icon: List },
        ...(board ? [{ value: 'board' as const, label: '보드', icon: Columns3 }] : []),
        { value: 'calendar', label: '달력', icon: CalendarDays },
      ]}
    />
  );
}

/** The last choice for a screen, kept only in this browser (a convenience, not data). */
export function useStoredView(key: string, fallback: ViewMode = 'list', allowed: readonly ViewMode[] = ['list', 'calendar']): [ViewMode, (v: ViewMode) => void] {
  const [value, setValue] = useState<ViewMode>(fallback);
  useEffect(() => {
    try {
      const stored = window.localStorage.getItem(`view:${key}`);
      // eslint-disable-next-line react-hooks/set-state-in-effect -- browser storage is only readable after hydration
      if (stored && (allowed as readonly string[]).includes(stored)) setValue(stored as ViewMode);
    } catch {
      // Storage unavailable: keep the default.
    }
    // `allowed` is a per-screen constant; re-reading storage when only its identity changes is pointless.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  const change = (v: ViewMode) => {
    setValue(v);
    try {
      window.localStorage.setItem(`view:${key}`, v);
    } catch {
      // The choice just isn't remembered.
    }
  };
  return [value, change];
}
