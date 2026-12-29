const warnedVariables = new Set<string>();

export function warnMysqlWithoutTls(
  ssl: unknown,
  sslVariable: string,
  logger: { warn(message: string): unknown }
): void {
  if (ssl || warnedVariables.has(sslVariable)) return;
  warnedVariables.add(sslVariable);
  logger.warn(
    `MySQL connects without TLS. Someone on the network path can read the data and recover the password. To turn TLS on, set ${sslVariable}.`
  );
}
