import { Injectable, Logger } from '@nestjs/common';
import type { ProjectMemberInvitation } from '@owox/idp-protocol';
import { IdpProjectionsFacade } from '../../../idp/facades/idp-projections.facade';
import { InviteProjectMemberCommand } from '../../dto/domain/invite-project-member.command';
import { toIdpRole } from '../../mappers/project-members.mapper';
import { ContextAccessService } from '../../services/context/context-access.service';
import { ContextService } from '../../services/context/context.service';
import {
  applyLocalMemberScope,
  resolveEffectiveScope,
  validateContextIdsIfAny,
} from './util/member-scope-saga.util';

@Injectable()
export class InviteProjectMemberService {
  private readonly logger = new Logger(InviteProjectMemberService.name);
  private readonly lastInvitations = new Map<string, Promise<unknown>>();

  constructor(
    private readonly idpProjectionsFacade: IdpProjectionsFacade,
    private readonly contextAccessService: ContextAccessService,
    private readonly contextService: ContextService
  ) {}

  /**
   * The role and the scope are two writes in two databases. Invitations of one person run one
   * after the other, so the person cannot get the role of one and the scope of the other.
   * ponytail: works inside one process; several instances need a lock in the database.
   */
  async run(command: InviteProjectMemberCommand): Promise<ProjectMemberInvitation> {
    const key = `${command.projectId}:${command.email.trim().toLowerCase()}`;
    const previous = this.lastInvitations.get(key) ?? Promise.resolve();
    const current = previous.catch(() => undefined).then(() => this.invite(command));
    this.lastInvitations.set(key, current);
    try {
      return await current;
    } finally {
      if (this.lastInvitations.get(key) === current) this.lastInvitations.delete(key);
    }
  }

  private async invite(command: InviteProjectMemberCommand): Promise<ProjectMemberInvitation> {
    const { projectId, actorUserId, email, role, roleScope, contextIds } = command;

    const effectiveScope = resolveEffectiveScope(role, roleScope, contextIds);

    await validateContextIdsIfAny(this.contextService, contextIds, projectId);

    const invitation = await this.idpProjectionsFacade.inviteMember(
      projectId,
      email,
      toIdpRole(role),
      actorUserId
    );

    if (invitation.userId) {
      await applyLocalMemberScope({
        contextAccessService: this.contextAccessService,
        logger: this.logger,
        userId: invitation.userId,
        projectId,
        role,
        effectiveScope,
        contextIds,
        failureLabel: `Invite accepted by IDP for ${email} in project ${projectId}`,
      });
    }

    return invitation;
  }
}
