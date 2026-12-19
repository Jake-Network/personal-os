'use client';

import { type ReactNode, useState } from 'react';

import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';

const EMOJI = [
  '📄',
  '📝',
  '📓',
  '📔',
  '📒',
  '📚',
  '📌',
  '📎',
  '🗂️',
  '🗓️',
  '📅',
  '⏰',
  '✅',
  '☑️',
  '🎯',
  '🚀',
  '🚧',
  '🔁',
  '⚖️',
  '💡',
  '🧠',
  '🔍',
  '🧭',
  '🗺️',
  '🏁',
  '⭐',
  '🔥',
  '✨',
  '🌱',
  '🌿',
  '🌳',
  '🌙',
  '☀️',
  '🌈',
  '☕',
  '🍀',
  '🎉',
  '🎨',
  '🎧',
  '🎬',
  '📷',
  '✈️',
  '🏠',
  '🏢',
  '💼',
  '💰',
  '💳',
  '📈',
  '📉',
  '🧾',
  '🏦',
  '🏃',
  '🏋️',
  '🧘',
  '🚴',
  '🥗',
  '💊',
  '❤️',
  '😊',
  '🙂',
  '🤔',
  '😴',
  '💬',
  '🤝',
  '👥',
  '🧑‍💻',
  '💻',
  '⌨️',
  '🛠️',
  '⚙️',
  '🔒',
  '🔑',
  '📦',
  '🧪',
  '📖',
  '✍️',
  '🎓',
  '🏆',
  '🧩',
  '🪴',
];

/** A small Notion-like icon picker: a fixed emoji set, random, and remove. */
export function EmojiPicker({ value, onChange, children }: { value: string | null; onChange: (icon: string | null) => void; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const pick = (icon: string | null) => {
    onChange(icon);
    setOpen(false);
  };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>{children}</PopoverTrigger>
      <PopoverContent align='start' className='w-[328px] p-2'>
        <div className='mb-1.5 flex items-center justify-between px-1 text-xs text-muted-foreground'>
          <span>아이콘</span>
          <div className='flex gap-1'>
            <button
              type='button'
              className='rounded px-1.5 py-0.5 hover:bg-muted'
              onClick={() => pick(EMOJI[Math.floor(Math.random() * EMOJI.length)])}>
              무작위
            </button>
            {value && (
              <button type='button' className='rounded px-1.5 py-0.5 hover:bg-muted' onClick={() => pick(null)}>
                제거
              </button>
            )}
          </div>
        </div>
        <div role='listbox' aria-label='아이콘 고르기' className='grid grid-cols-8 gap-0.5'>
          {EMOJI.map(icon => (
            <button
              key={icon}
              type='button'
              role='option'
              aria-selected={icon === value}
              aria-label={icon}
              onClick={() => pick(icon)}
              className='inline-flex size-9 items-center justify-center rounded-md text-xl hover:bg-muted aria-selected:bg-accent'>
              {icon}
            </button>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  );
}
