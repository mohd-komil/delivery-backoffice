'use client';

import { crewApiPath } from '@/shared/lib/crew-path';

import { useLocale, useTranslations } from 'next-intl';
import type { VisitDetail } from '@/shared/api/contracts';
import { formatVisitDate } from '@/shared/lib/visit-display';
import { DocumentViewerLink } from '@/shared/ui/document-viewer';

const purposeLabels={general:'documentGeneral',instruction:'documentInstruction',drawing:'documentDrawing'} as const;

export function DocumentLinks({visitId,documents}:{visitId:string;documents:NonNullable<VisitDetail['documents']>}) {
  const t=useTranslations('crew');
  const files=useTranslations('documents');
  const locale=useLocale();
  return <ul className="plain-list grid gap-2">
    {documents.map((document)=><li key={document.id} className="min-w-0 rounded-md border border-border bg-[var(--muted-surface)] p-2.5">
      <DocumentViewerLink url={crewApiPath(`/visits/${encodeURIComponent(visitId)}/documents/${encodeURIComponent(document.id)}`)} name={document.name} mime={document.mime}/>
      <p className="text-muted text-xs">{t(document.documentPurpose?purposeLabels[document.documentPurpose]:'documentPurposeUnknown')}
        {' · '}{document.documentVersion===null?t('documentVersionUnknown'):t('documentVersion',{version:document.documentVersion})}</p>
      <p className="text-muted text-xs">{document.documentSource==='odoo_import'?files('odoo'):t(document.documentSource==='local_upload'?'documentLocalUpload':'documentSourceUnknown')}
        {' · '}{formatVisitDate(document.createdAt,locale,{day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'})}
        {document.uploadedBy?` · ${document.uploadedBy.name}`:null}</p>
      {document.documentProvenance?<p className="text-muted text-xs wrap-anywhere">{document.documentProvenance.name} · {files('configuration',{id:document.documentProvenance.configurationId})}</p>:null}
    </li>)}
  </ul>;
}
