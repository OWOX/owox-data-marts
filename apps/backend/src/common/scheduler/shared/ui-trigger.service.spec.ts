import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { Repository } from 'typeorm';
import { TriggerStatus } from './entities/trigger-status';
import { UiTrigger } from './entities/ui-trigger.entity';
import { AuthorizationContext } from '../../../idp/types/auth.types';
import { UiTriggerService } from './ui-trigger.service';

interface TestResponse {
  value: string;
}

/**
 * Concrete subclass to exercise the abstract base service.
 */
class TestUiTriggerService extends UiTriggerService<TestResponse> {
  protected override readonly ownerOnly: boolean = false;
  readonly canReadMock = jest.fn().mockResolvedValue(true);

  constructor(repository: Repository<UiTrigger<TestResponse>>) {
    super(repository);
  }

  protected override canRead(
    trigger: UiTrigger<TestResponse>,
    context: AuthorizationContext
  ): Promise<boolean> {
    return this.canReadMock(trigger, context);
  }
}

class OwnerOnlyTestUiTriggerService extends TestUiTriggerService {
  protected override readonly ownerOnly = true;
}

describe('UiTriggerService tenant scoping', () => {
  const PROJECT = 'proj-1';
  const OTHER_PROJECT = 'proj-2';
  const USER = 'user-1';
  const ctx = (userId: string, projectId = PROJECT) =>
    ({ userId, projectId, roles: ['editor'] }) as unknown as AuthorizationContext;

  const createService = (
    overrides: Partial<UiTrigger<TestResponse>> = {},
    factory: (repo: Repository<UiTrigger<TestResponse>>) => UiTriggerService<TestResponse> = repo =>
      new TestUiTriggerService(repo)
  ) => {
    const stored = {
      id: 'trigger-1',
      projectId: PROJECT,
      userId: USER,
      status: TriggerStatus.SUCCESS,
      uiResponse: { value: 'ok' },
      ...overrides,
    } as UiTrigger<TestResponse>;

    const repository = {
      // Mirror the real query: a trigger is only visible when both id and
      // projectId match, so cross-project lookups resolve to null.
      findOne: jest.fn(({ where }: { where: { id: string; projectId: string } }) => {
        if (stored.id === where.id && stored.projectId === where.projectId) {
          return Promise.resolve(stored);
        }
        return Promise.resolve(null);
      }),
      remove: jest.fn().mockResolvedValue(undefined),
      save: jest.fn().mockResolvedValue(undefined),
    } as unknown as Repository<UiTrigger<TestResponse>>;

    const service = factory(repository);
    return { service, repository, stored };
  };

  describe('getTriggerStatus', () => {
    it('returns the status for a trigger in the authenticated project', async () => {
      const { service } = createService({ status: TriggerStatus.PROCESSING });

      await expect(service.getTriggerStatus('trigger-1', ctx(USER))).resolves.toBe(
        TriggerStatus.PROCESSING
      );
    });

    it('rejects a trigger from another project as not found', async () => {
      const { service } = createService();

      await expect(service.getTriggerStatus('trigger-1', ctx(USER, OTHER_PROJECT))).rejects.toThrow(
        NotFoundException
      );
    });

    it('fails closed without querying when projectId is missing', async () => {
      const { service, repository } = createService();

      await expect(
        service.getTriggerStatus('trigger-1', {
          ...ctx(USER),
          projectId: undefined as unknown as string,
        })
      ).rejects.toThrow(NotFoundException);
      // An undefined projectId must never reach the repository, where TypeORM
      // would drop it from the where clause and disable the tenant filter.
      expect(repository.findOne).not.toHaveBeenCalled();
    });
  });

  describe('getTriggerResponse', () => {
    it('returns and removes the response for a trigger in the authenticated project', async () => {
      const { service, repository, stored } = createService({ status: TriggerStatus.SUCCESS });

      await expect(service.getTriggerResponse('trigger-1', ctx(USER))).resolves.toEqual({
        value: 'ok',
      });
      expect(repository.remove).toHaveBeenCalledWith(stored);
    });

    it('does not return or remove a trigger from another project', async () => {
      const { service, repository } = createService({ status: TriggerStatus.SUCCESS });

      await expect(
        service.getTriggerResponse('trigger-1', ctx(USER, OTHER_PROJECT))
      ).rejects.toThrow(NotFoundException);
      expect(repository.remove).not.toHaveBeenCalled();
    });
  });

  describe('owner-only triggers', () => {
    const ownerOnly = () => createService({}, repo => new OwnerOnlyTestUiTriggerService(repo));

    it('hides the status and the response from another user and keeps the trigger', async () => {
      const { service, repository } = ownerOnly();
      await expect(service.getTriggerStatus('trigger-1', ctx('user-2'))).rejects.toBeInstanceOf(
        NotFoundException
      );
      await expect(service.getTriggerResponse('trigger-1', ctx('user-2'))).rejects.toBeInstanceOf(
        NotFoundException
      );
      expect(repository.remove).not.toHaveBeenCalled();
      await expect(service.getTriggerStatus('trigger-1', ctx(USER))).resolves.toBe(
        TriggerStatus.SUCCESS
      );
      await expect(service.getTriggerResponse('trigger-1', ctx(USER))).resolves.toEqual({
        value: 'ok',
      });
    });
  });

  it('gives another user the status and the response when the service is not owner-only', async () => {
    const { service } = createService();
    await expect(service.getTriggerStatus('trigger-1', ctx('user-2'))).resolves.toBe(
      TriggerStatus.SUCCESS
    );
    await expect(service.getTriggerResponse('trigger-1', ctx('user-2'))).resolves.toEqual({
      value: 'ok',
    });
  });

  describe('abortTriggerRun', () => {
    it('aborts a trigger owned by the user within the authenticated project', async () => {
      const { service, repository, stored } = createService({ status: TriggerStatus.IDLE });

      await service.abortTriggerRun('trigger-1', ctx(USER));

      expect(repository.remove).toHaveBeenCalledWith(stored);
    });

    it('does not abort a trigger from another project', async () => {
      const { service, repository } = createService({ status: TriggerStatus.IDLE });

      await expect(service.abortTriggerRun('trigger-1', ctx(USER, OTHER_PROJECT))).rejects.toThrow(
        NotFoundException
      );
      expect(repository.remove).not.toHaveBeenCalled();
    });

    it('forbids aborting another user trigger even within the same project', async () => {
      const { service, repository } = createService({
        status: TriggerStatus.IDLE,
        userId: 'someone-else',
      });

      await expect(service.abortTriggerRun('trigger-1', ctx(USER))).rejects.toThrow(
        ForbiddenException
      );
      expect(repository.remove).not.toHaveBeenCalled();
    });

    it('answers 404 to another user who cannot read the trigger', async () => {
      const { service, repository } = createService({
        status: TriggerStatus.IDLE,
        userId: 'someone-else',
      });
      (service as TestUiTriggerService).canReadMock.mockResolvedValue(false);

      await expect(service.abortTriggerRun('trigger-1', ctx(USER))).rejects.toThrow(
        NotFoundException
      );
      expect(repository.remove).not.toHaveBeenCalled();
    });

    it('rejects aborting a processing trigger that cannot transition', async () => {
      const { service } = createService({ status: TriggerStatus.CANCELLED });

      await expect(service.abortTriggerRun('trigger-1', ctx(USER))).rejects.toThrow(
        BadRequestException
      );
    });
  });

  describe('read access', () => {
    const denied = (overrides: Partial<UiTrigger<TestResponse>> = {}, ownerOnly = false) => {
      const made = createService(overrides, repo => {
        const service = ownerOnly
          ? new OwnerOnlyTestUiTriggerService(repo)
          : new TestUiTriggerService(repo);
        service.canReadMock.mockResolvedValue(false);
        return service;
      });
      return made;
    };

    it.each([false, true])(
      'answers 404 to status and response when canRead is false (ownerOnly=%p), even for the creator',
      async ownerOnly => {
        const { service, repository } = denied({}, ownerOnly);

        await expect(service.getTriggerStatus('trigger-1', ctx(USER))).rejects.toThrow(
          new NotFoundException('Trigger with id trigger-1 not found')
        );
        await expect(service.getTriggerResponse('trigger-1', ctx(USER))).rejects.toThrow(
          new NotFoundException('Trigger with id trigger-1 not found')
        );
        expect(repository.remove).not.toHaveBeenCalled();
      }
    );

    it('keeps the trigger when a user who is not the creator reads a final response', async () => {
      const { service, repository, stored } = createService();

      await expect(service.getTriggerResponse('trigger-1', ctx('user-2'))).resolves.toEqual({
        value: 'ok',
      });
      expect(repository.remove).not.toHaveBeenCalled();

      await expect(service.getTriggerResponse('trigger-1', ctx(USER))).resolves.toEqual({
        value: 'ok',
      });
      expect(repository.remove).toHaveBeenCalledWith(stored);
    });

    it('keeps an errored trigger for a non-creator and removes it for the creator', async () => {
      const { service, repository } = createService({ status: TriggerStatus.ERROR });

      await expect(service.getTriggerResponse('trigger-1', ctx('user-2'))).rejects.toThrow(
        BadRequestException
      );
      expect(repository.remove).not.toHaveBeenCalled();
      await expect(service.getTriggerResponse('trigger-1', ctx(USER))).rejects.toThrow(
        BadRequestException
      );
      expect(repository.remove).toHaveBeenCalledTimes(1);
    });

    it('answers 404 to abort by another user for an owner-only type', async () => {
      const { service, repository } = createService(
        { status: TriggerStatus.IDLE },
        repo => new OwnerOnlyTestUiTriggerService(repo)
      );

      await expect(service.abortTriggerRun('trigger-1', ctx('user-2'))).rejects.toBeInstanceOf(
        NotFoundException
      );
      expect(repository.remove).not.toHaveBeenCalled();
    });

    it('answers 403 to abort by another user for a project-wide type', async () => {
      const { service } = createService({ status: TriggerStatus.IDLE });

      await expect(service.abortTriggerRun('trigger-1', ctx('user-2'))).rejects.toBeInstanceOf(
        ForbiddenException
      );
    });

    it('lets the creator abort even when canRead is false', async () => {
      const { service, repository, stored } = denied({ status: TriggerStatus.IDLE });

      await service.abortTriggerRun('trigger-1', ctx(USER));

      expect(repository.remove).toHaveBeenCalledWith(stored);
    });
  });
});
