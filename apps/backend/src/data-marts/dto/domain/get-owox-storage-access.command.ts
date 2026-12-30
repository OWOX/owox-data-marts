export class GetOwoxStorageAccessCommand {
  constructor(
    public readonly projectId: string,
    public readonly userIds: string[]
  ) {}
}
