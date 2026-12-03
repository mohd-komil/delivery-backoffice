import { randomBytes } from 'node:crypto';
import { Body, CanActivate, Controller, ExecutionContext, ForbiddenException, Get, Global, HttpException, HttpStatus, Inject, Injectable, Module, Post, Req, Res, SetMetadata, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { CookieOptions, Response } from 'express';
import { z } from 'zod';
import { Database, rows } from '../database/database';
import { config } from '../config';
import type { OperatorActor } from '../domain/model';
import { VisitEmailSettings, VisitEmailSettingsModule } from '../operations/visit-email-settings';
import { CrewIdentity } from './crew-identity';
import { verifyLoginPassword } from './password';
import { header, LoginAttempts, sessionDigest, sessionToken } from './session';

export { hashPassword, verifyPassword } from './password';
export { header } from './session';

const BACKOFFICE_SESSION_COOKIE = 'backoffice_session';
function cookieOptions(): CookieOptions {
  return { httpOnly: true, sameSite: 'strict', secure: config().FRONTEND_ORIGIN.startsWith('https:'), path: '/api' };
}
const ActorSchema = z.object({id:z.string().uuid(),name:z.string(),role:z.enum(['admin','operator'])});
const UserSchema = ActorSchema.extend({password_hash:z.string()});
const actors = new WeakMap<object,OperatorActor>();
export function actor(request: unknown): OperatorActor {
  if (typeof request !== 'object' || request === null) throw new UnauthorizedException('Login required');
  const principal = actors.get(request);
  if (!principal) throw new UnauthorizedException('Login required');
  return principal;
}
export const Public = () => SetMetadata('public',true);
export const Admin = () => SetMetadata('admin',true);
export const CrewAccess = () => SetMetadata('crew', true);
export const VisitConfirmationAccess = () => SetMetadata('visit-confirmation', true);
@Injectable()
export class Identity {
  constructor(@Inject(Database) private readonly db:Database) {}
  async authenticate(request: unknown) {
    const token = sessionToken(request, BACKOFFICE_SESSION_COOKIE);
    if (!token) throw new UnauthorizedException('Login required');
    const found = await rows(this.db.source.manager,ActorSchema,'SELECT u.id,u.name,u.role FROM app_session s JOIN app_user u ON u.id=s.user_id WHERE s.token_hash=$1 AND s.expires_at > now()',[sessionDigest(token)]);
    const principal = found[0];
    if (!principal) throw new UnauthorizedException('Session expired');
    if (typeof request === 'object' && request !== null) actors.set(request,principal);
    return principal;
  }
  private readonly attempts = new LoginAttempts();
  private activeLogins = 0;

  async login(input: unknown) {
    const value = z.object({email:z.string().email().max(254),password:z.string().min(1).max(256)}).strict().parse(input);
    const email = value.email.toLowerCase();
    this.attempts.assertAllowed(email);
    // Bound pending logins before the lookup and scrypt verification.
    if (this.activeLogins >= 2) throw new HttpException('Too many simultaneous attempts; try again later', HttpStatus.TOO_MANY_REQUESTS);
    this.activeLogins++;
    try {
      const users = await rows(this.db.source.manager,UserSchema,'SELECT id,name,role,password_hash FROM app_user WHERE email=$1',[email]);
      const user = users[0];
      const valid = await verifyLoginPassword(value.password, user?.password_hash);
      if (!user || !valid) {
        this.attempts.failed(email);
        throw new UnauthorizedException('Invalid email or password');
      }
      this.attempts.succeeded(email);
      const token=randomBytes(32).toString('hex');
      await this.db.source.query('INSERT INTO app_session(token_hash,user_id,expires_at) VALUES($1,$2,now()+interval \'8 hours\')',[sessionDigest(token),user.id]);
      return {token,user:ActorSchema.parse(user)};
    } finally {
      this.activeLogins--;
    }
  }
  async logout(request:unknown) {
    const token=sessionToken(request, BACKOFFICE_SESSION_COOKIE);
    if(token) await this.db.source.query('DELETE FROM app_session WHERE token_hash=$1',[sessionDigest(token)]);
  }
}
@Injectable()
export class AccessGuard implements CanActivate {
  constructor(
    @Inject(Identity) private readonly identity:Identity,
    @Inject(CrewIdentity) private readonly crewIdentity:CrewIdentity,
    @Inject(Reflector) private readonly reflector:Reflector,
    @Inject(VisitEmailSettings) private readonly emailSettings: VisitEmailSettings,
  ) {}
  async canActivate(context:ExecutionContext) {
    const request:unknown=context.switchToHttp().getRequest<unknown>();
    const endpoints=[context.getHandler(),context.getClass()];
    const crew=this.reflector.getAllAndOverride<boolean>('crew',endpoints) === true;
    const publicEndpoint = this.reflector.getAllAndOverride<boolean>('public', endpoints) === true;
    const confirmation = publicEndpoint && this.reflector.getAllAndOverride<boolean>('visit-confirmation', endpoints) === true;
    this.assertRequestPolicy(request, crew ? 'crew' : confirmation ? 'confirmation' : 'backoffice');
    if (publicEndpoint) return true;
    if(crew) {
      await this.authenticateCrew(request);
      return true;
    }
    const principal=await this.identity.authenticate(request);
    if(this.reflector.getAllAndOverride<boolean>('admin',endpoints) && principal.role!=='admin') throw new ForbiddenException('Administrator permission required');
    return true;
  }

  async authorizeUpload(request: unknown, scope: 'crew' | 'backoffice'): Promise<void> {
    this.assertRequestPolicy(request, scope);
    if (scope === 'crew') await this.authenticateCrew(request);
    else await this.identity.authenticate(request);
  }

  private assertRequestPolicy(request: unknown, scope: 'crew' | 'backoffice' | 'confirmation'): void {
    const method = typeof request==='object' && request!==null && 'method' in request ? request.method : undefined;
    const safeMethod=method==='GET'||method==='HEAD'||method==='OPTIONS';
    const origin=header(request,'origin');
    const crew = scope === 'crew';
    if(!safeMethod || (crew && origin!==undefined)) {
      const environment=config();
      const allowedOrigin = crew
        ? environment.CREW_FRONTEND_ORIGIN
        : (scope === 'confirmation' ? this.emailSettings.httpsPublicOrigin() : undefined) ?? environment.FRONTEND_ORIGIN;
      const allowed=origin!==undefined && (origin===allowedOrigin || (crew && origin===environment.CREW_LAN_ORIGIN));
      if(!allowed) throw new ForbiddenException('Request origin is not allowed');
    }
    if(!safeMethod && !(header(request,'content-type')??'').startsWith('application/json')) throw new ForbiddenException('JSON requests required');
  }

  private async authenticateCrew(request: unknown): Promise<void> {
    const principal = await this.crewIdentity.authenticate(request);
    const expectedParticipant = header(request, 'x-crew-participant-id');
    // A queued command belongs to the account that created it, even if another tab changes the cookie.
    if (expectedParticipant !== undefined && expectedParticipant !== principal.id) {
      throw new ForbiddenException({ code: 'CREW_ACCOUNT_CHANGED', message: 'Sign in to the account that saved this action.' });
    }
  }
}
@Controller('auth')
export class IdentityController {
  constructor(@Inject(Identity) private readonly identity:Identity) {}
  @Public() @Post('login')
  async login(@Body() body:unknown,@Res({passthrough:true}) response:Response<unknown>) {
    const result=await this.identity.login(body);
    response.cookie(BACKOFFICE_SESSION_COOKIE,result.token,{ ...cookieOptions(), maxAge:8*60*60*1000 });
    return result.user;
  }
  @Get('me') me(@Req() request:unknown) { return actor(request); }
  @Post('logout') async logout(@Req() request:unknown,@Res({passthrough:true}) response:Response<unknown>) {
    await this.identity.logout(request); response.clearCookie(BACKOFFICE_SESSION_COOKIE,cookieOptions()); return {ok:true};
  }
}
@Global()
@Module({imports:[VisitEmailSettingsModule],providers:[Identity,CrewIdentity,AccessGuard],controllers:[IdentityController],exports:[Identity,CrewIdentity,AccessGuard]})
export class IdentityModule {}
