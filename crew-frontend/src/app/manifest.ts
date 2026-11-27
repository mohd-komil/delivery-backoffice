import type { MetadataRoute } from 'next';
import { crewInstallBrand } from '@/shared/pwa/install-brand';

export default function manifest(): MetadataRoute.Manifest {
  return {
    id: '/',
    name: crewInstallBrand.name,
    short_name: crewInstallBrand.name,
    description: 'Your assigned delivery visits and customer confirmation status.',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    theme_color: crewInstallBrand.background,
    background_color: crewInstallBrand.background,
    icons: [
      { src: `/icons/crew-192.png?v=${crewInstallBrand.iconVersion}`, sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: `/icons/crew-512.png?v=${crewInstallBrand.iconVersion}`, sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: `/icons/crew-maskable-512.png?v=${crewInstallBrand.iconVersion}`, sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  };
}
