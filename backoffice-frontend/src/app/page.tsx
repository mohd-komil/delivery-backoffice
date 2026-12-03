import { z } from 'zod';
import { Backoffice } from '@/components/backoffice';
import { views, workspaceSections } from '@/lib/contracts';
import { readDeliveryPage } from '@/lib/delivery-page-navigation';

export default async function HomePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const query = await searchParams;
  const section = workspaceSections.find((entry) => entry === query.section) ?? 'deliveries';
  const view = views.find((entry) => entry.id === query.view)?.id ?? 'inbox';
  return <Backoffice initialSection={section} initialView={view} initialDirectoryTab={query.tab === 'participants' ? 'participants' : 'crews'}
    initialDeliveryPage={readDeliveryPage((key) => query[key])}
    initialRouteDraftId={section === 'routes' ? z.uuid().safeParse(query.routeDraft).data : undefined} />;
}
