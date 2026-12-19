'use client';

import { createContext, type ReactNode, useCallback, useContext, useMemo, useRef, useState } from 'react';

import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';

export interface ConfirmOptions {
  title: string;
  /** What exactly is removed or changed, and what stays. */
  description?: ReactNode;
  confirmLabel?: string;
  destructive?: boolean;
  /** An extra choice made together with the confirmation (unchecked by default), e.g. "also delete X". */
  option?: { label: string; description?: string };
}

export interface ConfirmChoice {
  ok: boolean;
  /** Whether the extra option was checked when the user confirmed. */
  option: boolean;
}

type Confirm = (options: ConfirmOptions) => Promise<boolean>;
type ConfirmWithChoice = (options: ConfirmOptions) => Promise<ConfirmChoice>;

const ConfirmContext = createContext<{ confirm: Confirm; choose: ConfirmWithChoice } | null>(null);

export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [options, setOptions] = useState<ConfirmOptions | null>(null);
  const [checked, setChecked] = useState(false);
  const resolver = useRef<((choice: ConfirmChoice) => void) | null>(null);

  const choose = useCallback<ConfirmWithChoice>(next => {
    resolver.current?.({ ok: false, option: false });
    setChecked(false);
    setOptions(next);
    return new Promise(resolve => {
      resolver.current = resolve;
    });
  }, []);
  const value = useMemo(() => ({ choose, confirm: (next: ConfirmOptions) => choose(next).then(choice => choice.ok) }), [choose]);

  const close = (ok: boolean) => {
    resolver.current?.({ ok, option: ok && checked });
    resolver.current = null;
    setOptions(null);
  };

  return (
    <ConfirmContext.Provider value={value}>
      {children}
      <Dialog open={!!options} onOpenChange={open => !open && close(false)}>
        <DialogContent className='w-[min(420px,calc(100%-32px))]' role='alertdialog'>
          <DialogHeader>
            <DialogTitle>{options?.title}</DialogTitle>
            {options?.description && <DialogDescription className='text-ui text-muted-foreground'>{options.description}</DialogDescription>}
          </DialogHeader>
          {options?.option && (
            <label className='flex items-start gap-2 text-ui'>
              <Checkbox className='mt-0.5' checked={checked} onCheckedChange={v => setChecked(v === true)} />
              <span>
                {options.option.label}
                {options.option.description && <span className='block text-xs text-muted-foreground'>{options.option.description}</span>}
              </span>
            </label>
          )}
          <div className='flex justify-end gap-2'>
            {/* Enter on open must not delete: a destructive confirm starts on 취소. */}
            <Button autoFocus={options?.destructive} onClick={() => close(false)}>
              취소
            </Button>
            <Button variant={options?.destructive ? 'destructive-solid' : 'primary'} autoFocus={!options?.destructive} onClick={() => close(true)}>
              {options?.confirmLabel ?? '확인'}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </ConfirmContext.Provider>
  );
}

export function useConfirm(): Confirm {
  const value = useContext(ConfirmContext);
  if (!value) throw new Error('useConfirm must be used inside ConfirmProvider');
  return value.confirm;
}

/** A confirmation that also reports the state of its extra option (ConfirmOptions.option). */
export function useConfirmChoice(): ConfirmWithChoice {
  const value = useContext(ConfirmContext);
  if (!value) throw new Error('useConfirmChoice must be used inside ConfirmProvider');
  return value.choose;
}
