import { Module } from '@nestjs/common';
import { Files } from '../evidence/files';
import { Execution } from '../execution/execution';
import { Operations } from './operations';
import { Participants } from './participants';
import { Skills } from './skills';
import { DeliveryStore } from './store';
import { Vehicles } from './vehicles';
import { DeliveryPoints } from './delivery-points';
import { VisitEmailActions, VisitEmailController } from './visit-email-actions';
import { VisitEmails } from './visit-emails';
import { VisitEmailSettingsModule } from './visit-email-settings';
import { VisitEmailMailer } from './visit-email-mailer';
import { ResourceCalendar } from './resource-calendar';

const providers = [DeliveryStore, Operations, Files, Execution, Participants, Skills, Vehicles, DeliveryPoints,
  VisitEmails, VisitEmailActions, VisitEmailMailer, ResourceCalendar];

@Module({ imports: [VisitEmailSettingsModule], providers, controllers:[VisitEmailController], exports: [...providers, VisitEmailSettingsModule] })
export class OperationsModule {}
