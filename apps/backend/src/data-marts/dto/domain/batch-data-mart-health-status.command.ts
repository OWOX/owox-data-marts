export class BatchDataMartHealthStatusCommand {
  constructor(
    public readonly projectId: string,
    public readonly ids: string[],
    public readonly userId: string,
    public readonly roles: string[]
  ) {}
}
