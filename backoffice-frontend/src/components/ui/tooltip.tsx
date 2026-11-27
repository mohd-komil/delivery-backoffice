'use client';

import type { ComponentProps } from 'react';
import { Tooltip as TooltipPrimitive } from 'radix-ui';
import { cn } from '@/lib/utils';

export const TooltipProvider = TooltipPrimitive.Provider;
export const Tooltip = TooltipPrimitive.Root;
export const TooltipTrigger = TooltipPrimitive.Trigger;

export function TooltipContent({ className, sideOffset = 6, children, ...props }: ComponentProps<typeof TooltipPrimitive.Content>) {
  return <TooltipPrimitive.Portal><TooltipPrimitive.Content
    data-slot="tooltip-content" sideOffset={sideOffset}
    className={cn('z-[80] max-w-[min(24rem,calc(100vw-2rem))] break-words rounded-lg border border-border bg-popover px-3 py-2.5 text-xs text-popover-foreground shadow-lg', className)}
    {...props}
  >{children}<TooltipPrimitive.Arrow className="fill-popover" /></TooltipPrimitive.Content></TooltipPrimitive.Portal>;
}
