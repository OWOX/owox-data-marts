import { escapeBigQueryIdentifier, quoteBigQueryIdentifierPart } from './bigquery-identifier.utils';

describe('escapeBigQueryIdentifier', () => {
  it.each([
    ['my_table', '`my_table`'],
    ['project-1.dataset.table', '`project-1`.`dataset`.`table`'],
    ['`project-1`.dataset.table', '`project-1`.`dataset`.`table`'],
    ['`example.com:project`.ds.table', '`example.com:project`.`ds`.`table`'],
    ['events_*', '`events_*`'],
    ['', ''],
  ])('quotes %s', (identifier, expected) => {
    expect(escapeBigQueryIdentifier(identifier)).toBe(expected);
  });

  it.each([
    ['a trailing backslash', 'x\\', '`x\\\\`'],
    ['a backslash before a backtick', 'x\\`y', '`x\\\\\\`y`'],
    ['one backtick', 'a`b', '`a\\`b`'],
    ['a pair of backticks', 'a`b`c', '`a\\`b\\`c`'],
    ['a backslash in a quoted part', '`x\\`.y', '`x\\\\`.`y`'],
  ])('keeps a name with %s as one identifier', (_, identifier, expected) => {
    expect(escapeBigQueryIdentifier(identifier)).toBe(expected);
  });
});

describe('quoteBigQueryIdentifierPart', () => {
  it('keeps a dot inside the identifier', () => {
    expect(quoteBigQueryIdentifierPart('a.b')).toBe('`a.b`');
  });
});
