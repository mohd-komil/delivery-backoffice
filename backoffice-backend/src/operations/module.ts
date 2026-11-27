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
import { VisitEmailSettings } from './visit-email-settings';
import { VisitEmailMailer } from './visit-email-mailer';
import { ResourceCalendar } from './resource-calendar';

const providers = [DeliveryStore, Operations, Files, Execution, Participants, Skills, Vehicles, DeliveryPoints,
  VisitEmails, VisitEmailActions, VisitEmailSettings, VisitEmailMailer, ResourceCalendar];

@Module({ providers, controllers:[VisitEmailController], exports: providers })
export class OperationsModule {}
