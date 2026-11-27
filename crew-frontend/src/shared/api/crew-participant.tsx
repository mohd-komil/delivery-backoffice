'use client';

import { createContext, useContext } from 'react';

/** Scope for private device data; cached presentation identity never authorizes API writes. */
export const CrewParticipant = createContext<string | null>(null);
export function useCrewParticipant() { return useContext(CrewParticipant); }
