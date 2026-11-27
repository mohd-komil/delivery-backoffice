import type { Database } from '../../src/database/database';
import { DeliveryStore } from '../../src/operations/store';
import { VisitEmailMailer } from '../../src/operations/visit-email-mailer';
import { VisitEmailSettings } from '../../src/operations/visit-email-settings';
import { VisitEmails } from '../../src/operations/visit-emails';

class DisabledVisitEmailSettings extends VisitEmailSettings { override get() { return null; } }

/** Existing direct service fixtures explicitly exercise the feature-disabled application configuration. */
export function testDeliveryStore(database: Database): DeliveryStore {
  return new DeliveryStore(database,testVisitEmails(database));
}

export function testVisitEmails(database: Database): VisitEmails {
  return new VisitEmails(database,new DisabledVisitEmailSettings(),new VisitEmailMailer());
}
