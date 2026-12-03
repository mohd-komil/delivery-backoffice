'use client';

import { Combobox } from './ui/combobox';


import Image from 'next/image';
import { useFormatter, useLocale, useTranslations } from 'next-intl';
import { useRef, useState, type ReactNode } from 'react';
import { z } from 'zod';
import { API_URL } from '@/lib/api';
import type { DeliveryDetail, Appointment } from '@/lib/contracts';
import { sourceLineLabel } from '@/lib/source';
import { formatDateTime } from '@/lib/time';
import { uploadByteLimit } from '@/lib/document-file';
import { evidenceUploadBody } from '@/lib/evidence-upload';
import { Input } from './ui/input';
import { Button } from './ui/button';
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from './ui/accordion';
import { ActionForm, Field } from './ui';
import { DetailIcon, deliveryStatusLabel, type DeliveryText } from './delivery-detail-presentation';
import { DeliveryDetailCard } from './delivery-detail-card';
import { DocumentViewerLink } from './document-viewer';
import { DeliveryDocumentationReadiness } from './delivery-documentation-readiness';
import { DocumentRemove } from './document-remove';

export type FileUploadCommand = (path: string, body: unknown, method?: string) => Promise<number>;
type StoredFile = DeliveryDetail['files'][number];
type Document = NonNullable<Appointment['results'][number]['documentSnapshot']>[number];

function supersededFiles(files: StoredFile[], canSupersede: (file: StoredFile) => boolean) {
  return new Set(files.filter(canSupersede).flatMap(({ supersedesFileId }) => supersedesFileId ? [supersedesFileId] : []));
}

export function currentDeliveryDocuments(files: StoredFile[]) {
  const superseded = supersededFiles(files, (file) => file.status === 'ready');
  return files.filter((file) => file.kind === 'document' && file.status === 'ready'
    && !file.removedAt && !file.sourceWithdrawn && !superseded.has(file.id));
}

export function DeliveryDocumentLinks({ deliveryId, documents }: { deliveryId: string; documents: StoredFile[] }) {
  return <ul className="grid gap-1">
    {documents.map(({ id, name, mime }) => <li key={id} className="flex min-w-0 items-baseline gap-2">
      <DetailIcon name="file" className="shrink-0 self-center" />
      <DocumentViewerLink url={`${API_URL}/deliveries/${deliveryId}/files/${id}`} name={name} mime={mime}
        className="min-w-0 break-words text-left text-sm text-foreground hover:underline" />
    </li>)}
  </ul>;
}

export function DeliveryDocumentSummary({ detail }: { detail: DeliveryDetail }) {
  const t = useTranslations('delivery');
  const documents = currentDeliveryDocuments(detail.files).slice(0, 3);
  return documents.length ? <DeliveryDocumentLinks deliveryId={detail.delivery.id} documents={documents} /> : <p>{t('noFiles')}</p>;
}

function DocumentMetadata({ document }: { document: Document }) {
  const t = useTranslations('operationsFlow');
  const files = useTranslations('documentFiles');
  const locale = useLocale();
  return <>
    <p className="small muted">{t(document.documentPurpose ?? 'unknown')} · {document.documentVersion === null ? t('unknown') : t('version', { version: document.documentVersion })}</p>
    <p className="small muted">{document.documentSource === 'odoo_import' ? files('odoo') : t(document.documentSource === 'local_upload' ? 'localUpload' : 'unknown')} · {formatDateTime(document.createdAt, locale)}{document.uploadedBy ? ` · ${document.uploadedBy.name}` : ''}</p>
    {document.documentProvenance ? <p className="small muted break-words">{document.documentProvenance.name} · {files('configuration', { id: document.documentProvenance.configurationId })}</p> : null}
  </>;
}

export function DeliveryResultDocuments({ result, deliveryId }: { result: Appointment['results'][number]; deliveryId: string }) {
  const t = useTranslations('operationsFlow');
  const lineText = useTranslations('delivery');
  const locale = useLocale();
  const items = new Map(result.sourceSnapshot.items.map((item) => [item.sourceLineId, item]));
  return <details className="section-gap rounded-lg border border-border bg-background p-4"><summary className="cursor-pointer font-medium">{t('reportDocuments')}</summary>
    {result.documentSnapshot === undefined ? <p className="small muted">{t('noSnapshot')}</p>
      : result.documentSnapshot.length === 0 ? <p className="small muted">{lineText('noFiles')}</p>
        : <ul className="mt-3 grid gap-2">{result.documentSnapshot.map((document) => {
          const item = document.itemId === null ? undefined : items.get(document.itemId);
          return <li key={document.id} className="rounded-md border border-border bg-background p-3">
            <p className="small">{item ? sourceLineLabel(result.sourceSnapshot, item, locale) : document.itemId === null ? t('generalDocuments') : lineText('productLineId', { id: document.itemId })}</p>
            <DocumentViewerLink url={`${API_URL}/deliveries/${deliveryId}/files/${document.id}`} name={document.name} mime={document.mime} />
            <DocumentMetadata document={document} />
          </li>;
        })}</ul>}
  </details>;
}

function FileCard({ file, detail, canReplace, replaced, onReplace, command }: {
  file: StoredFile; detail: DeliveryDetail; canReplace: boolean; replaced: boolean; onReplace: () => void; command: FileUploadCommand;
}) {
  const t = useTranslations('delivery');
  const docs = useTranslations('operationsFlow');
  const files = useTranslations('documentFiles');
  const locale = useLocale();
  const format = useFormatter();
  const item = detail.delivery.source.items.find((entry) => entry.sourceLineId === file.itemId);
  const url = `${API_URL}/deliveries/${detail.delivery.id}/files/${file.id}`;
  return <article className="file-card bg-background shadow-xs">
    {file.mime.startsWith('image/') && file.status === 'ready' ? <Image unoptimized crossOrigin="use-credentials" width={120} height={90} src={url} alt={file.name} /> : <span className="file-icon" aria-hidden="true"><DetailIcon name="file" /></span>}
    <div className="min-w-0 space-y-1">
      <h4 className="break-words font-semibold">{file.name}</h4>
      <p className="small muted">{deliveryStatusLabel(t, file.kind)} · {format.number(file.size / 1024, { minimumFractionDigits: 1, maximumFractionDigits: 1 })} KB</p>
      <p className="small muted">{file.appointmentId ? t('visitNumber', { number: detail.delivery.appointments.findIndex((visit) => visit.id === file.appointmentId) + 1 }) : t('delivery')}
        {item ? ` · ${sourceLineLabel(detail.delivery.source, item, locale)}` : file.itemId ? ` · ${t('productLineId', { id: file.itemId })}` : ''}{file.issueId ? ` · ${t('linkedIssue')}` : ''}</p>
      {file.kind === 'document' ? <DocumentMetadata document={file} /> : <p className="small muted">{formatDateTime(file.createdAt, locale)}</p>}
      <div className="flex flex-wrap gap-1.5"><span className={file.status === 'ready' ? 'badge success' : 'badge warning'}>{deliveryStatusLabel(t, file.status)}</span>
        {file.kind === 'document' && file.status === 'ready' ? <span className="badge neutral">{file.removedAt ? files('removed') : file.sourceWithdrawn ? files('withdrawn') : docs(replaced ? 'replaced' : 'current')}</span> : null}</div>
      {file.removedAt ? <p className="small muted break-words">{file.removalReason} · {file.removedBy?.name} · {formatDateTime(file.removedAt, locale)}</p> : null}
    </div>
    <div className="flex flex-wrap gap-2">
      {file.status === 'ready' ? <DocumentViewerLink url={url} name={file.name} mime={file.mime} label={file.kind === 'document' ? files('open') : t('openFile')} className="button secondary small" /> : <span className="small muted">{t('fileUnavailable')}</span>}
      {canReplace ? <Button variant="outline" size="sm" onClick={onReplace}>{docs('replace')}</Button> : null}
      {canReplace ? <DocumentRemove fileId={file.id} name={file.name} version={detail.delivery.version} command={command} /> : null}
    </div>
  </article>;
}

export function DeliveryFiles({ detail, command }: { detail: DeliveryDetail; command: FileUploadCommand }) {
  const t = useTranslations('delivery');
  const docs = useTranslations('operationsFlow');
  const locale = useLocale();
  const [replacementId, setReplacementId] = useState<string | null>(null);
  const uploadSection = useRef<HTMLElement>(null);
  const replaced = supersededFiles(detail.files, (file) => file.status === 'ready');
  const replacing = supersededFiles(detail.files, (file) => file.status !== 'failed');
  const documents = detail.files.filter((file) => file.kind === 'document');
  const groups = new Map<number | null, StoredFile[]>();
  for (const document of documents) groups.set(document.itemId, [...(groups.get(document.itemId) ?? []), document]);
  const generalDocuments = groups.get(null) ?? [];
  const productGroups = [...groups].flatMap(([lineId, files]) => lineId === null ? [] : [{ lineId, files }])
    .sort((left, right) => left.lineId - right.lineId);
  const evidence = detail.files.filter((file) => file.kind !== 'document');
  const replacement = detail.files.find((file) => file.id === replacementId);
  function renderFiles(files: StoredFile[]) {
    return <div className="file-list">{files.map((file) => <FileCard key={file.id} file={file} detail={detail} replaced={replaced.has(file.id)}
      canReplace={!detail.delivery.completedAt && file.kind === 'document' && file.status === 'ready' && !replacing.has(file.id) && !file.removedAt && !file.sourceWithdrawn} command={command}
      onReplace={() => { setReplacementId(file.id); uploadSection.current?.scrollIntoView({ block: 'start' }); }} />)}</div>;
  }
  return <>
    <DeliveryDocumentationReadiness delivery={detail.delivery} command={command} />
    {generalDocuments.length > 0 ? <DeliveryDetailCard title={docs('generalDocuments')} icon="file" badge={t('privateStorage')}>
      <p className="small muted">{t('filesHint')}</p>
      {renderFiles(generalDocuments)}
    </DeliveryDetailCard> : null}
    {productGroups.length > 0 ? <DeliveryDetailCard title={docs('documents')} icon="instructions" badge={documents.length - generalDocuments.length}>
      <div className="space-y-5">{productGroups.map(({ lineId, files }) => {
        const item = detail.delivery.source.items.find((entry) => entry.sourceLineId === lineId);
        return <section className="rounded-lg border border-border bg-muted/30 p-4" key={lineId}>
          <h4 className="text-sm font-semibold [overflow-wrap:anywhere]">{item ? sourceLineLabel(detail.delivery.source, item, locale) : t('productLineId', { id: lineId })}</h4>{renderFiles(files)}
        </section>;
      })}</div>
    </DeliveryDetailCard> : null}
    {evidence.length > 0 ? <DeliveryDetailCard title={t('linkedEvidence')} icon="shield" badge={evidence.length}>
      {renderFiles(evidence)}
    </DeliveryDetailCard> : null}
    {!detail.delivery.completedAt ? <section ref={uploadSection} className="scroll-mt-4">
      <DeliveryDetailCard title={replacement ? docs('replace') : t('attachFile')} icon="file">
      <Field label={docs('replace')}><Combobox name="replacementFileId" value={replacement?.id ?? ''} onChange={(event) => setReplacementId(event.currentTarget.value || null)}>
        <option value="">{docs('newFile')}</option>{documents.filter((file) => file.status === 'ready' && !replacing.has(file.id) && !file.removedAt && !file.sourceWithdrawn).map((file) => <option key={file.id} value={file.id}>{file.name} · {file.itemId === null ? docs('generalDocuments') : t('productLineId', { id: file.itemId })}</option>)}
      </Combobox></Field>
      {replacement ? <p className="small muted">{docs('replaceHelp')}</p> : null}
      <UploadForm key={replacement?.id ?? 'new'} detail={detail} command={command} replacement={replacement} onUploaded={() => setReplacementId(null)} />
      </DeliveryDetailCard>
    </section> : null}
  </>;
}

export function UploadForm({ detail, command, replacement, onUploaded, requireScopeChoice = false, documentOnly = false, instructionLineId, renderForm }: {
  detail: DeliveryDetail; command: FileUploadCommand; replacement: StoredFile | undefined; onUploaded: () => void;
  requireScopeChoice?: boolean; documentOnly?: boolean; instructionLineId?: number; renderForm?: (form: ReactNode, uploading: boolean) => ReactNode;
}) {
  const t = useTranslations('delivery');
  const docs = useTranslations('operationsFlow');
  const locale = useLocale();
  const quick = useTranslations('documentUpload');
  const files = useTranslations('documentFiles');
  const [kind, setKind] = useState('document');
  const [selectedPurpose, setPurpose] = useState(replacement?.documentPurpose ?? 'general');
  const [selectedScope, setScope] = useState(replacement ? replacement.itemId?.toString() ?? 'delivery' : requireScopeChoice ? '' : 'delivery');
  const [appointmentId, setAppointmentId] = useState(replacement?.appointmentId ?? '');
  const [issueId, setIssueId] = useState(replacement?.issueId ?? '');
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const uploadReceipt = useRef<{ fingerprint: string; requestId: string } | null>(null);
  const isLineInstruction = instructionLineId !== undefined;
  const scope = isLineInstruction ? String(instructionLineId) : selectedScope;
  const purpose = isLineInstruction ? 'instruction' : selectedPurpose;
  const selectedItem = detail.delivery.source.items.find((item) => String(item.sourceLineId) === scope);
  const invalidScope = scope !== '' && scope !== 'delivery' && !selectedItem;
  const reviewRow = 'grid min-w-0 gap-1 py-3 @sm:grid-cols-[minmax(0,9rem)_minmax(0,1fr)] @sm:items-baseline @sm:gap-x-4';
  const review = <section aria-label={quick('review')} className="@container my-4 min-w-0 rounded-lg border border-border bg-card text-sm">
    <h3 className="rounded-t-lg border-b border-border bg-muted/50 px-4 py-3 text-sm font-semibold">{quick('review')}</h3>
    <dl className="divide-y divide-border px-4 [overflow-wrap:anywhere] [&_dt]:text-muted-foreground">
      <div className={reviewRow}>
        <dt>{quick('delivery')}</dt>
        <dd><span className="block font-mono font-semibold">{detail.delivery.source.pickingName}</span>
          <span className="mt-0.5 block text-xs text-muted-foreground">{detail.delivery.source.customer.name}</span></dd>
      </div>
      <div className={reviewRow}>
        <dt>{quick('target')}</dt>
        <dd className="font-medium">{selectedItem ? sourceLineLabel(detail.delivery.source, selectedItem, locale) : scope === 'delivery' ? quick('generalScope') : quick('chooseScope')}</dd>
      </div>
      <div className={reviewRow}>
        <dt>{quick('purpose')}</dt>
        <dd><span className="font-medium">{kind === 'document' ? docs(purpose) : t('operatorPhoto')}</span>
          {kind === 'document' ? <span className="mt-1 flex flex-wrap gap-1.5 text-xs text-muted-foreground">
            <span className="rounded-md bg-muted px-2 py-0.5">{quick('version', { version: (replacement?.documentVersion ?? 0) + 1 })}</span>
            <span className="rounded-md bg-muted px-2 py-0.5">{quick('source')}</span>
          </span> : null}</dd>
      </div>
      {selectedFile ? <div className={reviewRow}>
        <dt>{quick('file')}</dt><dd className="font-medium">{selectedFile.name}</dd>
      </div> : null}
    </dl>
  </section>;
  const form = <ActionForm submitLabel={t('uploadFile')} successMessage={quick('saved')} disabled={Boolean(detail.delivery.completedAt)} submitDisabled={invalidScope || uploading} onSubmit={async () => {
    const file = selectedFile;
    if (!scope) throw new Error(quick('chooseScopeError'));
    if (invalidScope) throw new Error(quick('inactiveLine'));
    if (!(file instanceof File) || file.size === 0) throw new Error(t('chooseFile'));
    if (file.size > uploadByteLimit(kind)) throw new Error(kind === 'document' ? files('documentLimit') : t('uploadLimit'));
    if (!['application/pdf', 'image/png', 'image/jpeg', 'text/plain'].includes(file.type)) throw new Error(t('uploadMime'));
    setUploading(true);
    try {
      const base64 = await readBase64(file, t);
      const payload = { name: file.name, base64, kind, appointmentId: replacement ? replacement.appointmentId : appointmentId || null,
        itemId: replacement ? replacement.itemId : scope === 'delivery' ? null : z.coerce.number().int().positive().parse(scope), issueId: replacement ? replacement.issueId : issueId || null,
        ...(kind === 'document' ? { documentPurpose: z.enum(['general', 'instruction', 'drawing']).parse(purpose) } : {}),
        ...(replacement ? { supersedesFileId: replacement.id } : {}),
      };
      const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(payload)));
      const fingerprint = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
      if (uploadReceipt.current?.fingerprint !== fingerprint) uploadReceipt.current = { fingerprint, requestId: crypto.randomUUID() };
      const body = await evidenceUploadBody(detail.delivery.id, { ...payload, requestId: uploadReceipt.current.requestId });
      await command('/files', body);
      uploadReceipt.current = null;
      setSelectedFile(null);
      if (fileInput.current) fileInput.current.value = '';
      onUploaded();
    } finally { setUploading(false); }
  }}>
    {isLineInstruction ? review : null}
    <Field label={t('file')} hint={files(kind === 'document' ? 'documentHint' : 'photoHint')}><Input ref={fileInput} type="file" name="file" accept="application/pdf,image/png,image/jpeg,text/plain" required={!selectedFile} onChange={(event) => { const file = event.currentTarget.files?.[0]; if (file) setSelectedFile(file); }} /></Field>
    {uploading ? <p role="status" className="small muted">{files('uploading')}</p> : null}
    {selectedFile ? <p className="small break-words text-info-foreground">{quick('selectedFile')}: {selectedFile.name}</p> : null}
    {!documentOnly && !isLineInstruction ? <Field label={t('kind')}><Combobox name="kind" value={kind} disabled={Boolean(replacement)} onChange={(event) => setKind(event.currentTarget.value)}><option value="document">{t('operatorDocument')}</option><option value="photo">{t('operatorPhoto')}</option></Combobox></Field> : null}
    {!isLineInstruction ? <div className="form-grid"><Field label={quick('scope')}><Combobox name="itemId" disabled={Boolean(replacement)} value={scope} required onChange={(event) => setScope(event.currentTarget.value)}>
      {requireScopeChoice ? <option value="" disabled>{quick('chooseScope')}</option> : null}<option value="delivery">{quick('generalScope')}</option>{detail.delivery.source.items.map((item) => <option key={item.sourceLineId} value={item.sourceLineId}>{sourceLineLabel(detail.delivery.source, item, locale)}</option>)}
    </Combobox></Field>
    {kind === 'document' ? <Field label={docs('purpose')}><Combobox name="documentPurpose" value={purpose} onChange={(event) => setPurpose(z.enum(['general', 'instruction', 'drawing']).parse(event.currentTarget.value))}><option value="general">{docs('general')}</option><option value="instruction">{docs('instruction')}</option><option value="drawing">{docs('drawing')}</option></Combobox></Field> : null}</div> : null}
    {invalidScope ? <p role="alert" className="text-sm text-destructive">{quick('inactiveLine')}</p> : null}
    {!isLineInstruction && (!documentOnly || detail.delivery.appointments.length > 0 || detail.delivery.issues.length > 0) ?
      <Accordion type="single" collapsible className="@container my-4 min-w-0 rounded-lg border border-border bg-card">
        <AccordionItem value="related-records">
          <AccordionTrigger className="min-h-11 px-4 focus-visible:ring-inset data-[state=open]:rounded-b-none">{quick('relatedRecords')}</AccordionTrigger>
          <AccordionContent forceMount className="grid min-w-0 gap-x-4 gap-y-3 rounded-b-lg border-t border-border px-4 py-4 data-[state=closed]:hidden @sm:grid-cols-2 [&_.field]:m-0 [&_.field]:min-w-0">
            <Field label={t('relatedVisit')}><Combobox name="appointmentId" disabled={Boolean(replacement)} value={appointmentId} onChange={(event) => setAppointmentId(event.currentTarget.value)}><option value="">{t('deliveryOnly')}</option>{detail.delivery.appointments.map((visit, index) => <option key={visit.id} value={visit.id}>{t('visitNumber', { number: index + 1 })} · {formatDateTime(visit.startsAt, locale)}</option>)}</Combobox></Field>
            <Field label={t('relatedIssue')}><Combobox name="issueId" disabled={Boolean(replacement)} value={issueId} onChange={(event) => setIssueId(event.currentTarget.value)}><option value="">{t('none')}</option>{detail.delivery.issues.map((issue) => <option key={issue.id} value={issue.id}>{deliveryStatusLabel(t, issue.type)} · {issue.description.slice(0, 40)}</option>)}</Combobox></Field>
          </AccordionContent>
        </AccordionItem>
      </Accordion> : null}
    {isLineInstruction ? null : review}
  </ActionForm>;
  return renderForm ? renderForm(form, uploading) : form;
}

function readBase64(file: File, t: DeliveryText): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error(t('readFileError')));
    reader.onabort = () => reject(new Error(t('uploadInterrupted')));
    reader.onload = () => { const result = reader.result; if (typeof result !== 'string') reject(new Error(t('invalidFile'))); else resolve(result.slice(result.indexOf(',') + 1)); };
    reader.readAsDataURL(file);
  });
}
