'use client';

import { Activity, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from './ui/button';
import { Dialog, DialogContent, DialogTitle, useDialogClose } from './ui/dialog';

/** Keep the month visible on desktop; use one accessible inspector on narrower screens. */
export function CalendarInspectionPanel({ children, title, active, onClose, selectionKey }: {
  children?: ReactNode; title: string; active: boolean; onClose: () => void; selectionKey: string | null;
}) {
  const t = useTranslations('calendarWorkspace');
  const [compact, setCompact] = useState(() => typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(max-width: 1399px)').matches);
  const dialog = useDialogClose(onClose);
  const heading = useRef<HTMLHeadingElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const rememberedScroll = useRef(0);
  const restoringFrame = useRef<number | null>(null);
  const previousActive = useRef(active);
  useLayoutEffect(() => {
    const returning = active && !previousActive.current;
    if (!active && previousActive.current && scroll.current) rememberedScroll.current = scroll.current.scrollTop;
    previousActive.current = active;
    if (!returning || !compact) return;
    const position = rememberedScroll.current;
    // Native dialog focus cleanup can scroll the retained inspector after React restores its heading.
    heading.current?.focus({ preventScroll: true });
    if (scroll.current) scroll.current.scrollTop = position;
    restoringFrame.current = window.requestAnimationFrame(() => {
      if (scroll.current) scroll.current.scrollTop = position;
      rememberedScroll.current = position;
      restoringFrame.current = null;
    });
    return () => {
      if (restoringFrame.current !== null) window.cancelAnimationFrame(restoringFrame.current);
      restoringFrame.current = null;
    };
  }, [active, compact, selectionKey]);
  useEffect(() => { rememberedScroll.current = 0; if (scroll.current) scroll.current.scrollTop = 0; }, [selectionKey, compact]);
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const media = window.matchMedia('(max-width: 1399px)');
    const changed = () => setCompact(media.matches);
    media.addEventListener('change', changed);
    return () => media.removeEventListener('change', changed);
  }, []);
  if (!compact) return <aside aria-label={title} className="min-w-0 min-[1400px]:sticky min-[1400px]:top-4"><div ref={scroll} className="max-h-[calc(100vh-2rem)] space-y-4 overflow-y-auto pr-1">{children}</div></aside>;
  // Activity retains the portal's DOM/state while cleaning up its modal effects when the original opens.
  return <Activity mode={active ? 'visible' : 'hidden'}><Dialog open={dialog.open} onOpenChange={(open) => { if (!open && previousActive.current) dialog.close(); }}>
    <DialogContent ref={scroll} translate="no" className="dialog max-h-[90vh] space-y-4 !p-4 sm:max-w-xl" aria-describedby={undefined}
      onClickCapture={(event) => { if (previousActive.current) rememberedScroll.current = event.currentTarget.scrollTop; }}
      onScroll={(event) => { if (previousActive.current && restoringFrame.current === null) rememberedScroll.current = event.currentTarget.scrollTop; }}
      onOpenAutoFocus={(event) => { event.preventDefault(); heading.current?.focus({ preventScroll: true }); }}
      onCloseAutoFocus={(event) => { if (!previousActive.current) event.preventDefault(); }}>
      <div className="sticky -top-4 z-10 -mx-4 -mt-4 flex items-center justify-between gap-3 border-b border-border bg-background px-4 py-3">
        <DialogTitle ref={heading} tabIndex={-1} className="text-sm font-semibold">{title}</DialogTitle><Button type="button" variant="ghost" size="icon" aria-label={t('closeInspector')} onClick={dialog.close}>×</Button>
      </div>
      {children}
    </DialogContent>
  </Dialog></Activity>;
}
