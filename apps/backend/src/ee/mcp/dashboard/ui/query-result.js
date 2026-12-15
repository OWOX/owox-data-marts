/* global dashboardUi, numericFieldTypes */
const connectionError = message => Object.assign(Error(message), { clearRows: true });

const accessCodes = new Set([
  401,
  403,
  'CLIENT_HTTP_AUTHENTICATION',
  'CLIENT_HTTP_FORBIDDEN',
  'permission_denied',
  'invalid_token',
  'missing_scope',
  'insufficient_scope',
  'access_denied',
  'project_inactive',
]);

function isAccessError(error) {
  return [error?.status, error?.code, error?.error_code, error?.data?.error_code].some(code =>
    accessCodes.has(code)
  );
}

function toDay(v) {
  if (v == null) return null;
  const s = String(v).trim();
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (m) return `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`;
  m = s.match(/^(\d{4})-(\d{2})$/);
  if (m) return `${m[1]}-${m[2]}-01`;
  // MCP serializes native warehouse Dates with Date.toString(), including the server's UTC offset.
  if (/\bGMT[+-]\d{4}(?: \([^)]*\))?$/.test(s)) {
    const timestamp = Date.parse(s);
    if (Number.isFinite(timestamp)) return new Date(timestamp).toISOString().slice(0, 10);
  }
  return null;
}

function extractTable(result, martId, expected, allowTruncated = false) {
  const text = result.content?.find(item => item.type === 'text')?.text;
  let data = result.structuredContent;
  if (!data && text) {
    try {
      data = JSON.parse(text);
    } catch {
      /* The host can return a plain-text rejection. */
    }
  }
  if (result.isError) {
    if (data?.error_code === 'permission_denied' && data.error_scope === 'data_mart')
      throw Object.assign(Error('Your current OWOX connection cannot read this Data Mart.'), {
        deniedDataMart: martId,
        reason: data.error_code,
      });
    if (!data?.error_code || isAccessError(data))
      throw Object.assign(
        connectionError('The current OWOX connection did not authorize this request.'),
        { reason: data?.error_code }
      );
    throw Object.assign(
      Error(String(data?.message || text || 'The host declined the query.').slice(0, 240)),
      { reason: data.error_code }
    );
  }
  if (data?.source?.data_mart?.id !== martId)
    throw connectionError('The result came from a different or unidentified Data Mart.');
  if (typeof data.truncated !== 'boolean') throw Error('OWOX did not report result completeness.');
  if (data.truncated && !allowTruncated)
    throw Error('OWOX returned an incomplete result. Narrow this query before using its numbers.');
  const cols = data.column_metadata;
  if (
    !Array.isArray(cols) ||
    !cols.length ||
    typeof data.rows !== 'string' ||
    cols.some(c => typeof c?.name !== 'string') ||
    new Set(cols.map(c => c.name)).size !== cols.length
  ) {
    throw Error('OWOX returned an unsupported column format.');
  }
  const names = new Set(cols.map(col => col.name));
  if ([...expected].some(name => !names.has(name)))
    throw Error('The Data Mart returned different field names. Update the dashboard definition.');
  const [header, ...lines] = data.rows.split('\n');
  if (header.split('\t').length !== cols.length || lines.length !== data.returned_rows)
    throw Error('The TSV row count or header does not match its metadata.');
  const unescape = v =>
    v.replace(/\\([\\tnr])/g, (_, ch) => ({ '\\': '\\', t: '\t', n: '\n', r: '\r' })[ch]);
  const precisionAndScale = /\s*\(\s*\d+(?:\s*,\s*-?\d+)?\s*\)$/;
  const numericColumns = cols.map(
    ({ type }) =>
      typeof type === 'string' &&
      numericFieldTypes.has(type.trim().replace(precisionAndScale, '').toUpperCase())
  );
  const rows = lines.map(line => {
    const cells = line.split('\t');
    if (cells.length !== cols.length) throw Error('A TSV row does not match its metadata.');
    return Object.fromEntries(
      cols.map((col, index) => {
        const raw = unescape(cells[index]);
        if (raw !== '' && numericColumns[index] && (!raw.trim() || !Number.isFinite(Number(raw))))
          throw Error('A numeric column returned an invalid value.');
        // Keep dimension keys exact. Metric calculations convert their own values to numbers.
        return [col.name, raw === '' ? null : raw];
      })
    );
  });
  const totals =
    data.totals_error || data.calculation_origin?.totals === 'failed'
      ? null
      : Object.fromEntries(
          Object.entries(data.totals || {}).map(([key, value]) => [
            key,
            typeof value === 'string' && value.trim() ? Number(value) : value,
          ])
        );
  return {
    rows,
    totals,
    columns: cols.map(col => col.name),
    truncated: data.truncated,
    updated: data.data_last_updated?.data_last_updated_at || null,
    coverage: data.data_last_updated?.coverage || null,
    mart: data.source.data_mart,
  };
}

Object.assign(dashboardUi, { connectionError, isAccessError, extractTable, toDay });
