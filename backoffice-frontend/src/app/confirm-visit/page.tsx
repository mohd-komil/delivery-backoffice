import type { Metadata } from 'next';
import { PublicVisitConfirmation } from '@/components/public-visit-confirmation';

export const metadata: Metadata = {
  title: 'Confirm your visit · MOHD',
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
};

export default function ConfirmVisitPage() { return <PublicVisitConfirmation />; }
