export class GetNotificationSettingsCommand {
  constructor(
    public readonly projectId: string,
    public readonly canEdit: boolean
  ) {}
}
