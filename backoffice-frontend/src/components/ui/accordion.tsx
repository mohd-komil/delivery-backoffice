'use client';

import type { ComponentProps } from 'react';
import { Accordion as Primitive } from 'radix-ui';
import { cn } from '@/lib/utils';

export const Accordion = Primitive.Root;
export const AccordionItem = Primitive.Item;

export function AccordionTrigger({ children, className, ...props }: ComponentProps<typeof Primitive.Trigger>) {
  return <Primitive.Header className="min-w-0"><Primitive.Trigger
    className={cn('group flex w-full min-w-0 items-center justify-between gap-3 rounded-lg px-3 py-2.5 text-left text-sm font-medium outline-none transition-colors hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring', className)} {...props}>
    {children}
    <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" className="size-4 shrink-0 text-muted-foreground motion-safe:transition-transform group-data-[state=open]:rotate-180"><path d="m6 9 6 6 6-6" /></svg>
  </Primitive.Trigger></Primitive.Header>;
}

export function AccordionContent({ className, ...props }: ComponentProps<typeof Primitive.Content>) {
  return <Primitive.Content className={cn('min-w-0 px-3 pb-3', className)} {...props} />;
}
