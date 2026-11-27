export class ResolveJoinPathsCommand {
  constructor(
    public readonly dataMartId: string,
    public readonly projectId: string,
    public readonly userId: string,
    public readonly roles: string[],
    public readonly columnNames: string[],
    public readonly aliasPaths: string[],
    public readonly includeDraftTargets = false
  ) {}
}
