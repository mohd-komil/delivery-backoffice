import assert from 'node:assert/strict';
import { act,createElement } from 'react';
import test from 'node:test';
import { EmailDelivery } from '../src/components/email-delivery';
import { emailDeliverySchema } from '../src/lib/email-delivery';
import { messagesForLocale } from '../src/i18n/messages';
import { ApiFixture,deliveryId,domHarness,waitFor,button } from './refresh-fixtures';

const appointmentId='03f76516-e912-4c10-a075-a76d282eeb3e';
function monitor() {
  return emailDeliverySchema.parse({items:[{deliveryId,appointmentId,version:1,pickingName:'DEMO/EMAIL/1',customerName:'DEMO Client',recipient:'customer@example.test',
    startsAt:'2027-01-04T09:00:00.000Z',endsAt:'2027-01-04T10:00:00.000Z',state:'send_failed',attempts:5,
    createdAt:'2026-11-20T09:00:00.000Z',sentAt:null,nextRetryAt:null,expiresAt:'2027-01-04T09:00:00.000Z',canResend:true,retriesExhausted:true,failureCode:'authorization_required'}],
    total:1,page:1,pageSize:10,summary:[{state:'send_failed',count:1}],transport:{configured:true,mode:'gmail_api',authorizationRequired:true}});
}
void test('email monitor renders actionable diagnostics in all supported languages',()=>{
  for(const locale of ['en','it','ru','uz'] as const){const messages=messagesForLocale(locale).emailDelivery;for(const key of ['authorization_required','recipient_not_allowed','exhausted','reconnect'] as const)assert.ok(messages[key].length>10);}
});
void test('Refresh keeps email rows and typed search; resending requires an explicit command',async()=>{
  const fallback=new ApiFixture().fetch;const calls:{method:string;path:string}[]=[];
  class MonitorApi extends ApiFixture { override readonly fetch:typeof fetch=async(input,init)=>{
    const url=new URL(typeof input==='string'?input:input instanceof URL?input.href:input.url);
    if(url.pathname.endsWith('/email-delivery')){calls.push({method:init?.method??'GET',path:url.pathname});return Response.json(monitor());}
    return fallback(input,init);
  }; }
  const api=new MonitorApi();
  const h=await domHarness(api);
  try {
    const opened:string[]=[];await h.render(createElement(EmailDelivery,{onOpen:(id)=>opened.push(id)}));
    await waitFor(()=>h.container.textContent?.includes('Automatic retries exhausted')===true,'mail diagnostics');
    const row=h.container.querySelector('tbody tr');const input=h.container.querySelector('input');assert.ok(input instanceof HTMLInputElement);
    await act(async()=>{const setter=Object.getOwnPropertyDescriptor(h.dom.window.HTMLInputElement.prototype,'value')?.set;assert.ok(setter);setter.call(input,'unsaved customer search');input.dispatchEvent(new h.dom.window.Event('input',{bubbles:true}));});
    await act(async()=>button(h.container,'Refresh').click());
    await waitFor(()=>calls.length===2,'refresh completes');
    assert.equal(h.container.querySelector('tbody tr'),row);assert.equal(input.value,'unsaved customer search');
    assert.ok(calls.every(({method})=>method==='GET'));assert.deepEqual(opened,[]);
    await act(async()=>button(h.container,'Open visit').click());assert.deepEqual(opened,[deliveryId]);
  } finally {await h.close();}
});
