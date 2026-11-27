import type { MetadataRoute } from 'next';
import { crewPath } from '@/shared/lib/crew-path';
import { crewInstallBrand } from '@/shared/pwa/install-brand';

export default function manifest(): MetadataRoute.Manifest {
  const scope = crewPath('/');
  return {
    id: scope,
    name: crewInstallBrand.name,
    short_name: crewInstallBrand.name,
    description: 'Your assigned delivery visits and customer confirmation status.',
    start_url: scope === '/' ? scope : crewPath('/visits'),
    scope,
    display: 'standalone',
    theme_color: crewInstallBrand.background,
    background_color: crewInstallBrand.background,
    icons: [
      { src: crewPath(`/icons/crew-192.png?v=${crewInstallBrand.iconVersion}`), sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: crewPath(`/icons/crew-512.png?v=${crewInstallBrand.iconVersion}`), sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: crewPath(`/icons/crew-maskable-512.png?v=${crewInstallBrand.iconVersion}`), sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  };
}
