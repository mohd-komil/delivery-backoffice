import { deviceDrafts } from '@/shared/lib/private-drafts';
import { subscribeAcknowledgements } from '@/shared/offline/runtime';
import { readReportDraft } from './report-storage';
import { deviceOutbox } from '@/shared/offline/outbox';

export async function removePendingReportCommand(ownerId: string, visitId: string, requestId: string) {
  const outbox = deviceOutbox();
  if (!outbox) throw new Error('Device storage unavailable');
  const pending = (await outbox.list(ownerId)).find((command) => command.requestId === requestId
    && command.aggregateId === visitId && command.path.endsWith('/finish'));
  if (pending && !await outbox.remove(ownerId, requestId)) throw new Error('Report is sending');
}

/** Slice-owned validation stays outside shared infrastructure. */
export function watchConfirmedReports() {
  return subscribeAcknowledgements((command) => {
    if (!command.path.endsWith('/finish') || command.aggregateKind !== 'visit') return;
    const storage = deviceDrafts();
    if (!storage) throw new Error('Device report storage unavailable');
    return storage.removeIf(command.ownerId, command.aggregateId, (raw) =>
      readReportDraft(raw, command.ownerId, command.aggregateId)?.pending?.requestId === command.requestId,
    ).then(() => undefined);
  }, { reports: true });
}
