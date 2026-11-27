'use client';

import { useLocale, useTranslations } from 'next-intl';
import { useRef, useState } from 'react';
import { z } from 'zod';
import type { Delivery } from '@/lib/contracts';
import { formatDateTime } from '@/lib/time';
import { DeliveryDetailCard } from './delivery-detail-card';
import { ActionForm, Field } from './ui';
import { Combobox } from './ui/combobox';

const statusSchema = z.enum(['to_upload', 'ready']);

export function DeliveryDocumentationReadiness({ delivery, command }: {
  delivery: Delivery; command: (path: string, body: unknown, method?: string) => Promise<number>;
}) {
  const t = useTranslations('documentFiles');
  const locale = useLocale();
  const readiness = delivery.documentationReadiness;
  const [draftStatus, setDraftStatus] = useState<z.infer<typeof statusSchema> | null>(null);
  const status = draftStatus ?? readiness?.status ?? 'to_upload';
  const request = useRef<{ status: z.infer<typeof statusSchema>; version: number; requestId: string } | null>(null);
  return <DeliveryDetailCard title={t('readiness')} icon="instructions" badge={t(readiness ? readiness.status === 'ready' ? 'ready' : 'toUpload' : 'unset')}>
    <p className="mb-3 text-sm text-muted-foreground">{t('reminder')}</p>
    {readiness ? <p className="mb-3 text-xs text-muted-foreground">{t('updated', { name: readiness.updatedBy.name, date: formatDateTime(readiness.updatedAt, locale) })}</p> : null}
    {!delivery.completedAt ? <ActionForm dataVersion={delivery.version} dataScope={readiness ? `${readiness.status}:${readiness.revision}` : 'unset'} followLatestWhenUntouched
      onRebaseDraft={() => { request.current = null; setDraftStatus(null); }} submitLabel={t('save')} successMessage={t('saved')} onSubmit={async () => {
      if (request.current?.status !== status || request.current.version !== delivery.version) {
        request.current = { status, version: delivery.version, requestId: crypto.randomUUID() };
      }
      const version = await command('/documentation-readiness', { version: delivery.version, requestId: request.current.requestId, status }, 'PATCH');
      request.current = null; setDraftStatus(null);
      return version;
    }}>
      <Field label={t('status')}><Combobox name="documentationReadiness" value={status} onChange={(event) => setDraftStatus(statusSchema.parse(event.currentTarget.value))}>
        <option value="to_upload">{t('toUpload')}</option><option value="ready">{t('ready')}</option>
      </Combobox></Field>
    </ActionForm> : null}
  </DeliveryDetailCard>;
}
