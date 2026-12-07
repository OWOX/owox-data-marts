export const PROJECT_CREDITS_FACADE = Symbol('PROJECT_CREDITS_FACADE');

export interface ProjectCreditsFacade {
  /** True when the project used all its credits; false when billing is not configured or on any failure. */
  creditsUsedUp(projectId: string): Promise<boolean>;
}
