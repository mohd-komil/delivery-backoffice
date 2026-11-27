'use client';

import { useTranslations } from 'next-intl';
import type { InboxMapData } from '@/lib/inbox-map';
import { Button } from './ui/button';
import { DataTable } from './ui/data-table';
import { Input } from './ui/input';

export function InboxMissingCoordinates({ data, search, busy, onSearchChange, onSearch, onClear, onPageChange, onOpen }: {
  data: InboxMapData; search: string; busy: boolean;
  onSearchChange: (value: string) => void; onSearch: () => void; onClear: () => void;
  onPageChange: (page: number) => void; onOpen: (id: string) => void;
}) {
  const t = useTranslations('inboxMap');
  return <section aria-label={t('missingTitle')} className="mt-4 min-w-0 rounded-lg border border-border bg-muted/20 p-3 sm:p-4">
    <div className="flex flex-wrap items-start justify-between gap-2">
      <div><h3 className="text-sm font-semibold">{t('missingTitle')} <span className="ml-1 rounded-md bg-muted px-2 py-0.5 font-mono text-xs tabular-nums">{data.missingCount}</span></h3>
        <p className="mt-1 max-w-3xl text-xs leading-relaxed text-muted-foreground">{t('missingHelp')}</p></div>
    </div>
    <form className="my-4 grid items-end gap-2 sm:grid-cols-[minmax(0,1fr)_auto_auto]" onSubmit={(event) => { event.preventDefault(); onSearch(); }}>
      <label className="block min-w-0 text-xs font-medium"><span className="mb-1.5 block">{t('missingSearch')}</span>
        <Input type="search" name="missingSearch" maxLength={100} value={search} onChange={(event) => onSearchChange(event.currentTarget.value)} placeholder={t('missingSearchPlaceholder')} /></label>
      <Button type="submit" variant="outline" className="h-10" disabled={busy}>{t('searchMissing')}</Button>
      <Button type="button" variant="ghost" className="h-10" onClick={onClear} disabled={!search && data.missingTotal === data.missingCount && data.missingPage === 1}>{t('clearMissingSearch')}</Button>
    </form>
    <p className="mb-3 text-xs text-muted-foreground">{t('placeholderPolicy')}</p>
    <DataTable caption={t('missingTitle')} className="w-full text-xs" containerClassName="rounded-md border border-border bg-background"
      header={<tr><th scope="col">{t('missingDelivery')}</th><th scope="col">{t('missingAddress')}</th><th scope="col">{t('missingReason')}</th></tr>}
      rows={data.missingCoordinates.map((delivery) => <tr key={delivery.deliveryId}>
        <td className="align-top"><Button type="button" variant="ghost" className="h-auto min-h-8 p-0 text-xs font-semibold text-foreground underline decoration-border underline-offset-4 hover:decoration-current" aria-label={t('openDelivery', { picking: delivery.pickingName })} onClick={() => onOpen(delivery.deliveryId)}>{delivery.pickingName}</Button>
          <p className="mt-1 font-medium">{delivery.customerName}</p><p className="mt-1 text-muted-foreground">{delivery.orderNames.join(' · ')}</p></td>
        <td className="max-w-xs align-top leading-relaxed"><p>{delivery.address?.trim() || t('addressMissing')}</p>
          <p className="mt-1 text-muted-foreground">{[delivery.geography.city, delivery.geography.province, delivery.geography.postalCode].filter(Boolean).join(', ')}</p></td>
        <td className="max-w-sm align-top"><span className={`inline-flex rounded-md border px-2 py-1 font-medium ${delivery.missingReason === 'failed' ? 'border-destructive/30 bg-destructive/10 text-destructive' : delivery.missingReason === 'pending' || delivery.missingReason === 'not_requested' ? 'border-sky-500/25 bg-sky-500/10 text-sky-700 dark:text-sky-300' : 'border-border bg-muted text-foreground'}`}>{t(`reason.${delivery.missingReason}`)}</span>
          <p className="mt-1.5 leading-relaxed text-muted-foreground">{t(`reasonHelp.${delivery.missingReason}`)}</p></td>
      </tr>)}
      emptyRow={<tr><td colSpan={3} className="py-8 text-center text-muted-foreground">{t('missingNoResults')}</td></tr>}
      pagination={{ page: data.missingPage, pageSize: data.missingPageSize, total: data.missingTotal, onPageChange, disabled: busy }} />
  </section>;
}
