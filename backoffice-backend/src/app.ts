import 'reflect-metadata';
import type { IncomingMessage } from 'node:http';
import { ArgumentsHost, Catch, Controller, ExceptionFilter, Get, HttpException, Inject, Module } from '@nestjs/common';
import { APP_GUARD, NestFactory } from '@nestjs/core';
import { type NestExpressApplication } from '@nestjs/platform-express';
import type { NextFunction, Request, Response } from 'express';
import helmet from 'helmet';
import { ZodError } from 'zod';
import { config } from './config';
import { Database, DatabaseModule } from './database/database';
import { AccessGuard, IdentityModule, Public } from './identity/identity';
import { IdSchema } from './domain/model';
import { DomainError } from './domain/rules';
import { OperationsModule } from './operations/module';
import { OperationsController } from './operations/controller';
import { Importer } from './integration/importer';
import { ImportGeocoding } from './integration/import-geocoding';
import { ImportDocuments } from './integration/import-documents';
import { CdnDocuments } from './integration/cdn-documents';
import { SourceReview } from './integration/source-review';
import { apiDocument } from './openapi';
import { CrewModule } from './crew/controller';
import { CREW_FINISH_JSON_MAX_BYTES } from './crew/contracts';
import { RoutingModule } from './routing/module';
import { DispatcherModule } from './dispatcher/module';
import { TimeStandardsModule } from './planning/time-standards-module';
import { EmailMonitorModule } from './operations/email-monitor';
import { VisitEmailSettings } from './operations/visit-email-settings';
import { DOCUMENT_UPLOAD_JSON_MAX_BYTES } from './evidence/files';

export { OperationsModule } from './operations/module';

@Catch()
class Errors implements ExceptionFilter {
  catch(error:unknown,host:ArgumentsHost) {
    const response=host.switchToHttp().getResponse<Response<unknown>>();
    if(error instanceof ZodError) {response.status(400).json({code:'INVALID_INPUT',message:error.issues.map((issue)=>issue.path.join('.')+': '+issue.message).join('; ')});return;}
    if(error instanceof DomainError) {response.status(error.status).json({code:error.code,message:error.message,details:error.details});return;}
    // Parser adapters may construct their own exception instance; accept only these known names/statuses.
    // Never reflect parser messages, which can contain fragments of the submitted body.
    if(error instanceof Error && 'status' in error) {
      if(['BadRequestException','HttpException'].includes(error.name) && error.status===400) {
        response.status(400).json({code:'INVALID_REQUEST',message:'Request input is malformed or does not meet the operation requirements'});return;
      }
      if(['PayloadTooLargeException','HttpException'].includes(error.name) && error.status===413) {
        response.status(413).json({code:'PAYLOAD_TOO_LARGE',message:'Request body exceeds the allowed size'});return;
      }
    }
    if(error instanceof HttpException) {response.status(error.getStatus()).json({code:'HTTP_'+String(error.getStatus()),message:error.message});return;}
    console.error('Request failed:',error instanceof Error?error.name:'Unknown error');
    response.status(500).json({code:'INTERNAL_ERROR',message:'Operation failed. Check local diagnostics and try again.'});
  }
}
@Controller()
class SystemController {
  constructor(@Inject(Database) private readonly db:Database) {}
  @Public() @Get('health') async health() {
    await this.db.source.query('SELECT 1');
    const external = config().ODOO_SOURCE_MODE === 'odoo18';
    return {status:'ok',database:'delivery_backoffice',sourceKind:external?'odoo_readonly':'synthetic',
      sourceModel:external?'Odoo customer-schema test copy (read only)':'synthetic Odoo teaching model'};
  }
  @Get('openapi.json') openapi() {return apiDocument();}
}
@Module({imports:[OperationsModule,RoutingModule],providers:[Importer,ImportGeocoding,ImportDocuments,CdnDocuments,SourceReview],exports:[Importer,SourceReview]})
export class IntegrationModule {}
@Module({imports:[DatabaseModule,IdentityModule,OperationsModule,IntegrationModule,CrewModule,RoutingModule,DispatcherModule,TimeStandardsModule,EmailMonitorModule],controllers:[SystemController,OperationsController],providers:[{provide:APP_GUARD,useClass:AccessGuard}]})
export class AppModule {}

const crewFinishUpload = /^\/api\/crew\/visits\/([^/]+)\/finish\/?$/i;
const crewIssueUpload = /^\/api\/crew\/visits\/([^/]+)\/issues\/?$/i;
const deliveryFileUpload = /^\/api\/deliveries\/([^/]+)\/files\/?$/i;
const publicConfirmationPath = /^\/api\/public\/visit-confirmation\/(?:preview|confirm)\/?$/i;

function uploadId(request: IncomingMessage, route: RegExp): string | undefined {
  if (request.method !== 'POST') return undefined;
  return route.exec(request.url?.split('?', 1)[0] ?? '')?.[1];
}

function isLargeUploadJson(request: IncomingMessage, route: RegExp): boolean {
  const contentType = request.headers['content-type']?.split(';', 1)[0]?.trim().toLowerCase();
  return contentType === 'application/json' && IdSchema.safeParse(uploadId(request, route)).success;
}

export function configureApplication(app:NestExpressApplication) {
  app.setGlobalPrefix('api');
  app.use(['/api/crew', '/api/deliveries', '/api/routes', '/api/participants', '/api/crews', '/api/templates', '/api/dispatcher', '/api/planning', '/api/email-delivery', '/api/calendar', '/api/public/visit-confirmation'], (_request: unknown, response: Response<unknown>, next: NextFunction) => {
    response.setHeader('Cache-Control', 'private, no-store');
    next();
  });
  // The separate frontend and API use different loopback ports but the same site.
  app.use(helmet({crossOriginResourcePolicy:{policy:'same-site'}}));
  const backofficeCors = {origin:config().FRONTEND_ORIGIN,credentials:true,methods:['GET','POST','PATCH','DELETE','OPTIONS'],allowedHeaders:['Content-Type']};
  const emailSettings = app.get(VisitEmailSettings);
  app.enableCors((request: Request, callback) => {
    // Crew requests use a same-origin proxy. Cookies on loopback can span ports.
    const crew = /^\/api\/crew(?:\/|$)/i.test(request.path);
    if (publicConfirmationPath.test(request.path)) {
      const allowedOrigin = emailSettings.httpsPublicOrigin() ?? backofficeCors.origin;
      callback(null, { origin: request.get('origin') === allowedOrigin ? allowedOrigin : false, methods: ['POST', 'OPTIONS'], allowedHeaders: ['Content-Type'] });
      return;
    }
    callback(null, crew ? { origin: false } : backofficeCors);
  });
  const access = app.get(AccessGuard);
  app.use((request: Request, response: Response<unknown>, next: NextFunction) => {
    const scope = uploadId(request, crewFinishUpload) || uploadId(request, crewIssueUpload)
      ? 'crew' : uploadId(request, deliveryFileUpload) ? 'backoffice' : undefined;
    if (!scope) { next(); return; }
    // Admit the session before reading JSON. The route guard rechecks it before executing the command.
    void access.authorizeUpload(request, scope).then(() => next(), (error: unknown) => {
      response.setHeader('Connection', 'close');
      next(error);
    });
  });
  app.useBodyParser('json', { limit: CREW_FINISH_JSON_MAX_BYTES, type: (request) => isLargeUploadJson(request, crewFinishUpload) });
  app.useBodyParser('json', { limit: DOCUMENT_UPLOAD_JSON_MAX_BYTES, type: (request) => isLargeUploadJson(request, deliveryFileUpload) });
  app.useBodyParser('json',{limit:'8mb'});
  app.useGlobalFilters(new Errors());
  return app;
}
export async function createApp(quiet=false) {
  const app=await NestFactory.create<NestExpressApplication>(AppModule,{logger:quiet?false:['error','warn','log'],bodyParser:false});
  configureApplication(app);
  app.enableShutdownHooks();
  return app;
}
