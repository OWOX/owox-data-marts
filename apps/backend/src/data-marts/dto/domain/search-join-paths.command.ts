export class SearchJoinPathsCommand {
  constructor(
    public readonly dataMartId: string,
    public readonly projectId: string,
    public readonly userId: string,
    public readonly roles: string[],
    public readonly query: string,
    public readonly cursor?: string,
    public readonly limit?: number,
    public readonly includeDraftTargets = false
  ) {}
}
