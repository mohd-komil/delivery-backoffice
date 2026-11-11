import { Body, Controller, Get, Inject, Module, Param, Patch, Post, Req, Res } from '@nestjs/common';
import type { CookieOptions, Response } from 'express';
import { config } from '../config';
import { IdSchema } from '../domain/model';
import { sendPrivateDownload } from '../evidence/download-response';
import { prepareStagedUpload, readUploadPayload } from '../evidence/staged-upload';
import { CREW_SESSION_COOKIE, CREW_SESSION_DURATION_MS, CrewIdentity, crewActor } from '../identity/crew-identity';
import { CrewAccess, Public } from '../identity/identity';
import { OperationsModule } from '../operations/module';
import { CrewLogoutInput, CrewLogoutResult } from './contracts';
import { CrewExecution } from './execution';
import { CrewVisits } from './visits';

function sessionCookieOptions(): CookieOptions {
  return { httpOnly: true, sameSite: 'strict', secure: config().CREW_FRONTEND_ORIGIN.startsWith('https:'), path: '/api/crew' };
}

@CrewAccess()
@Controller('crew/auth')
export class CrewAuthController {
  constructor(@Inject(CrewIdentity) private readonly identity: CrewIdentity) {}

  @Public()
  @Post('login')
  async login(@Body() body: unknown, @Res({ passthrough: true }) response: Response<unknown>) {
    const { token, profile } = await this.identity.login(body);
    response.cookie(CREW_SESSION_COOKIE, token, { ...sessionCookieOptions(), maxAge: CREW_SESSION_DURATION_MS });
    return profile;
  }

  @Get('me')
  me(@Req() request: unknown) { return crewActor(request); }

  @Post('logout')
  async logout(@Body() body: unknown, @Req() request: unknown, @Res({ passthrough: true }) response: Response<unknown>) {
    CrewLogoutInput.parse(body);
    await this.identity.logout(request);
    response.clearCookie(CREW_SESSION_COOKIE, sessionCookieOptions());
    return CrewLogoutResult.parse({ ok: true });
  }
}

@CrewAccess()
@Controller('crew/visits')
export class CrewVisitsController {
  constructor(@Inject(CrewVisits) private readonly visits: CrewVisits, @Inject(CrewExecution) private readonly execution: CrewExecution) {}

  @Get()
  list(@Req() request: unknown) { return this.visits.list(crewActor(request)); }

  @Get(':id')
  detail(@Param('id') id: string, @Req() request: unknown) { return this.visits.detail(id, crewActor(request)); }

  @Get(':id/documents/:fileId')
  async document(@Param('id') id: string, @Param('fileId') fileId: string, @Req() request: unknown, @Res() response: Response<unknown>) {
    await sendPrivateDownload(response, await this.visits.downloadDocument(id, fileId, crewActor(request)));
  }

  @Post(':id/start')
  start(@Param('id') id: string, @Body() input: unknown, @Req() request: unknown) {
    return this.execution.start(id, input, request);
  }

  @Patch(':id/checklist/:checklistId')
  checklist(@Param('id') id: string, @Param('checklistId') checklistId: string, @Body() input: unknown, @Req() request: unknown) {
    return this.execution.checklist(id, checklistId, input, request);
  }

  private stagedUpload(id: string, request: unknown, action: 'crew-issue' | 'crew-finish') {
    const resourceId = IdSchema.parse(id);
    const principal = crewActor(request);
    return {
      scope: { action, resourceId, actorId: principal.id },
      authorize: () => this.execution.authorizeUpload(resourceId, principal, action),
    };
  }

  @Post(':id/issues/upload')
  prepareIssueUpload(@Param('id') id: string, @Body() input: unknown, @Req() request: unknown) {
    const { scope, authorize } = this.stagedUpload(id, request, 'crew-issue');
    return prepareStagedUpload(scope, input, authorize);
  }

  @Post(':id/issues')
  async issue(@Param('id') id: string, @Body() input: unknown, @Req() request: unknown) {
    const { scope, authorize } = this.stagedUpload(id, request, 'crew-issue');
    return this.execution.issue(id, await readUploadPayload(scope, input, authorize), request);
  }

  @Post(':id/finish/upload')
  prepareFinishUpload(@Param('id') id: string, @Body() input: unknown, @Req() request: unknown) {
    const { scope, authorize } = this.stagedUpload(id, request, 'crew-finish');
    return prepareStagedUpload(scope, input, authorize);
  }

  @Post(':id/finish')
  async finish(@Param('id') id: string, @Body() input: unknown, @Req() request: unknown) {
    const { scope, authorize } = this.stagedUpload(id, request, 'crew-finish');
    return this.execution.finish(id, await readUploadPayload(scope, input, authorize), request);
  }

  @Post(':id/attempt-failure')
  attemptFailure(@Param('id') id: string, @Body() input: unknown, @Req() request: unknown) {
    return this.execution.attemptFailure(id, input, request);
  }
}

@Module({ imports: [OperationsModule], controllers: [CrewAuthController, CrewVisitsController], providers: [CrewVisits, CrewExecution] })
export class CrewModule {}
