import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Member, MemberRole } from '@prisma/client';
import type { AuthenticatedRequest } from '../common/decorators/current-user.decorator';
import { OrgsService } from './orgs.service';
import { ORG_ROLES_KEY } from './roles.decorator';

/** Resolves the caller's membership in `:orgId` and enforces `@OrgRoles(...)`. */
@Injectable()
export class OrgRoleGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly orgs: OrgsService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const roles = this.reflector.getAllAndOverride<MemberRole[]>(ORG_ROLES_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);

    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const params = request.params as Record<string, string | undefined>;
    const orgId = params.orgId ?? params.id;
    // Collection routes such as `POST /orgs` and `GET /orgs` carry no `:orgId`;
    // they only need the JWT, so there is nothing to scope here.
    if (!orgId) {
      return true;
    }

    const address = request.user.address;
    const member = await this.orgs.requireMember(orgId, address);

    if (roles && roles.length > 0 && !roles.includes(member.role)) {
      throw new ForbiddenException('Insufficient role');
    }

    (request as AuthenticatedRequest & { member?: Member }).member = member;
    return true;
  }
}
