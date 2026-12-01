export class GetJoinPathChildrenCommand {
  constructor(
    public readonly dataMartId: string,
    public readonly projectId: string,
    public readonly userId: string,
    public readonly roles: string[],
    public readonly path: string,
    public readonly includeDraftTargets = false
  ) {}
}
