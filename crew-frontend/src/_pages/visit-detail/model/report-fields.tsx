'use client';

import { createContext, useContext } from 'react';

export const ReportFields = createContext<Readonly<Record<string, string>>>({});
export function useReportField(name: string, fallback = '') { return useContext(ReportFields)[name] ?? fallback; }
