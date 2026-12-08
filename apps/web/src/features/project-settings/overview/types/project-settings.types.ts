export interface ProjectSettings {
  description: string | null;
}

export interface UpdateProjectDescriptionRequest {
  description: string | null;
}

export interface ProjectCreditsStatus {
  creditsUsedUp: boolean;
}
