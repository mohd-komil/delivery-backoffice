'use client';

import { useEffect } from 'react';
import { crewPath } from '../lib/crew-path';

export function RegisterWorker() {
  useEffect(() => {
    if (process.env.NODE_ENV !== 'production' || !window.isSecureContext || !('serviceWorker' in navigator)) return;
    void navigator.serviceWorker.register(crewPath('/sw.js'), { scope: crewPath('/') }).catch(() => {
      // Installation support is optional; the online application remains usable.
    });
  }, []);

  return null;
}
