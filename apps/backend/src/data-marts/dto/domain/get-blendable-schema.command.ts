export class GetBlendableSchemaCommand {
  constructor(
    public readonly dataMartId: string,
    public readonly projectId: string,
    public readonly userId: string,
    public readonly roles: string[],
    public readonly includeDraftTargets = false,
    public readonly lazyJoinPaths = false
  ) {}
}
