'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { apiRequest, errorMessage, mutate } from '@/lib/api';
import { detailSchema } from '@/lib/contracts';
import { emailDeliverySchema, emailFilters, type EmailDeliveryData, type EmailFilter } from '@/lib/email-delivery';
import { formatDateTime } from '@/lib/time';
import { Button } from './ui/button';
import { Card } from './ui/card';
import { Combobox } from './ui/combobox';
import { Input } from './ui/input';
import { DataTable } from './ui/data-table';
import { Field, Notice, Pending } from './ui';
import { PageHeadingTitle } from './page-help';

export function EmailDelivery({ onOpen }: { onOpen: (deliveryId: string) => void }) {
  const t = useTranslations('emailDelivery');
  const locale = useLocale();
  const [filter,setFilter] = useState<EmailFilter>('attention');
  const [search,setSearch] = useState('');
  const [query,setQuery] = useState('');
  const [page,setPage] = useState(1);
  const [revision,setRevision] = useState(0);
  const [data,setData] = useState<EmailDeliveryData | null>(null);
  const [loading,setLoading] = useState(true);
  const [error,setError] = useState<unknown>(null);
  const [sending,setSending] = useState<string | null>(null);
  const pending = useRef(new Map<string,{version:number;requestId:string}>());
  const requestEpoch = useRef(0);
  const refresh = useCallback(() => { setRevision((value)=>value+1); },[]);

  useEffect(() => {
    const controller = new AbortController();
    const epoch = ++requestEpoch.current;
    const parameters = new URLSearchParams({status:filter,search:query,page:String(page)});
    void apiRequest(`/email-delivery?${parameters}`,emailDeliverySchema,{signal:controller.signal}).then((value) => {
      if (controller.signal.aborted || epoch!==requestEpoch.current) return;
      setData(value);setError(null);setLoading(false);
      if(value.page!==page) setPage(value.page);
    },(failure:unknown) => { if(!controller.signal.aborted && epoch===requestEpoch.current){setError(failure);setLoading(false);} });
    return () => controller.abort();
  },[filter,query,page,revision]);

  async function resend(item: EmailDeliveryData['items'][number]) {
    if(sending!==null) return;
    setSending(item.appointmentId);
    const previous = pending.current.get(item.appointmentId);
    const attempt = previous?.version===item.version ? previous : {version:item.version,requestId:crypto.randomUUID()};
    pending.current.set(item.appointmentId,attempt);
    try {
      await mutate(`/deliveries/${item.deliveryId}/appointments/${item.appointmentId}/confirmation-email/resend`,detailSchema,attempt);
      pending.current.delete(item.appointmentId);
      toast.success(t('resent'));refresh();
    } catch(failure:unknown) { toast.error(errorMessage(failure,locale));refresh(); }
    finally { setSending(null); }
  }

  return <section className="space-y-5">
    <div className="page-heading"><div><p className="eyebrow">{t('eyebrow')}</p><PageHeadingTitle title={t('title')} topic="email" /><p className="subtitle">{t('subtitle')}</p></div>
      <Button variant="outline" disabled={loading} onClick={()=>{setLoading(true);refresh();}}>{t(loading?'refreshing':'refresh')}</Button></div>
    {data ? <div className="grid gap-3 sm:grid-cols-3">
      {([{key:'transport',value:data.transport.configured ? data.transport.mode==='gmail_api'?<span className="inline-flex items-center gap-2.5"><span aria-hidden="true" className="size-7 shrink-0 bg-[url(/brands/gmail.svg)] bg-contain bg-center bg-no-repeat" />Gmail API</span>:'SMTP':t('disabled')},
        {key:'attention',value:data.summary.filter(({state})=>['send_failed','expired','missing_email','not_sent'].includes(state)).reduce((sum,entry)=>sum+entry.count,0)},
        {key:'sent',value:data.summary.find(({state})=>state==='sent')?.count??0}] as const).map(({key,value})=><Card key={key} className="p-4"><p className="text-xs text-muted-foreground">{t(key)}</p><p className="mt-2 text-2xl font-semibold tabular-nums">{value}</p></Card>)}
    </div> : null}
    {data?.transport.authorizationRequired ? <Notice tone="error">{t('reconnect')}</Notice> : null}
    {data && !data.transport.configured ? <Notice>{t('disabledHint')}</Notice> : null}
    <Card className="p-4"><form className="email-delivery-filters grid items-end gap-3 sm:grid-cols-[minmax(12rem,16rem)_minmax(0,1fr)_auto]" onSubmit={(event)=>{event.preventDefault();setPage(1);setQuery(search.trim());setLoading(true);refresh();}}>
      <Field label={t('status')}><Combobox className="h-10" value={filter} onChange={(event)=>{const next=emailFilters.find((value)=>value===event.currentTarget.value);if(next){setFilter(next);setPage(1);setLoading(true);}}}>{emailFilters.map((value)=><option key={value} value={value}>{t(value)}</option>)}</Combobox></Field>
      <Field label={t('search')}><Input value={search} maxLength={100} onChange={(event)=>setSearch(event.currentTarget.value)} placeholder={t('searchHint')} /></Field>
      <Button type="submit" variant="outline" className="h-10 w-full sm:w-auto">{t('apply')}</Button>
    </form></Card>
    <p className="text-xs text-muted-foreground">{t('resendHint')}</p>
    {error ? <Notice tone="error">{errorMessage(error,locale)}</Notice> : null}
    {!data && loading ? <Pending /> : null}
    {data ? <div aria-busy={loading}><DataTable caption={t('title')} className="min-w-[900px]"
      header={<tr>{(['visit','recipient','status','attempts','nextAction','actions'] as const).map((key)=><th key={key}>{t(key)}</th>)}</tr>}
      rows={data.items.map((item)=><tr key={item.appointmentId}>
        <td><Button variant="ghost" className="underline underline-offset-4" onClick={()=>onOpen(item.deliveryId)}>{item.pickingName}</Button><p className="text-sm">{item.customerName}</p><p className="text-xs text-muted-foreground">{formatDateTime(item.startsAt,locale)}</p></td>
        <td className="break-all">{item.recipient??t('missing_email')}</td>
        <td><span className={`inline-flex rounded-md border px-2 py-1 text-xs font-medium ${item.state==='send_failed'?'border-destructive text-destructive':'border-border bg-muted'}`}>{t(item.state)}</span>{item.retriesExhausted?<p className="mt-2 text-xs text-destructive">{t('exhausted')}</p>:null}{item.sentAt?<p className="mt-1 text-xs text-muted-foreground">{t('sentAt',{date:formatDateTime(item.sentAt,locale)})}</p>:null}</td>
        <td className="font-mono tabular-nums">{item.attempts}/5</td>
        <td className="max-w-80 text-sm">{item.failureCode ? t(item.failureCode) : item.state==='missing_email'?t('missingHint'):item.state==='not_sent'?t('notSentHint'):t('noFailure')}{item.nextRetryAt?<p className="mt-1 text-xs text-muted-foreground">{t('retryAt',{date:formatDateTime(item.nextRetryAt,locale)})}</p>:null}</td>
        <td><div className="flex flex-wrap gap-2"><Button variant="outline" size="sm" onClick={()=>onOpen(item.deliveryId)}>{t('open')}</Button>{item.canResend?<Button size="sm" disabled={sending!==null||loading} onClick={()=>{void resend(item);}}>{t(sending===item.appointmentId?'resending':'resend')}</Button>:null}</div></td>
      </tr>)} emptyRow={<tr><td colSpan={6} className="p-8 text-center text-muted-foreground">{t('empty')}</td></tr>}
      pagination={{page:data.page,pageSize:10,total:data.total,disabled:loading,onPageChange:(next)=>{setPage(next);setLoading(true);}}} /></div>:null}
  </section>;
}
