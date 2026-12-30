export class SqlDryRunResult {
  constructor(
    public readonly isValid: boolean,
    public readonly error?: string,
    public readonly bytes?: number,
    /** Result column name to declared-type name. Only BigQuery fills it. */
    public readonly columnTypes?: ReadonlyMap<string, string>,
    /** Tables and views the query reads, as `project.dataset.table`. Only BigQuery fills it, and only with a complete list. */
    public readonly referencedTables?: readonly string[]
  ) {}

  public static success(
    bytes?: number,
    columnTypes?: ReadonlyMap<string, string>,
    referencedTables?: readonly string[]
  ): SqlDryRunResult {
    return new SqlDryRunResult(true, undefined, bytes, columnTypes, referencedTables);
  }

  public static failed(error: string): SqlDryRunResult {
    return new SqlDryRunResult(false, error);
  }
}
