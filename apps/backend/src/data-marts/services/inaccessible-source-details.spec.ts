import {
  AvailableSourceDto,
  BlendedFieldDto,
  JoinPathLevelDto,
} from '../dto/domain/blendable-schema.dto';
import { buildBlendedFieldUnifiedName } from './blended-field-name';
import { omitInaccessibleSourceDetails } from './inaccessible-source-details';

const source = (aliasPath: string, isAccessibleForReporting: boolean): AvailableSourceDto =>
  Object.assign(new AvailableSourceDto(), {
    aliasPath,
    title: `Title of ${aliasPath}`,
    description: `Description of ${aliasPath}`,
    joinDescription: `Join of ${aliasPath}`,
    depth: aliasPath.split('.').length,
    uniqueCountKeyFields: ['id'],
    mainGrainKeyFields: ['parent_id'],
    isAccessibleForReporting,
  });

const field = (aliasPath: string, name: string, isHidden = false): BlendedFieldDto =>
  Object.assign(new BlendedFieldDto(), {
    aliasPath,
    name: buildBlendedFieldUnifiedName(aliasPath, name),
    originalFieldName: name,
    alias: `Alias of ${name}`,
    description: `Description of ${name}`,
    isHidden,
  });

const level = (
  availableSources: AvailableSourceDto[],
  blendedFields: BlendedFieldDto[],
  hiddenFieldNames: string[] = []
): JoinPathLevelDto =>
  Object.assign(new JoinPathLevelDto(), { availableSources, blendedFields, hiddenFieldNames });

describe('omitInaccessibleSourceDetails', () => {
  it('omits the descriptions of a source without access and keeps its title and field names', () => {
    const dto = omitInaccessibleSourceDetails(
      level([source('orders', false)], [field('orders', 'amount')])
    );

    expect(dto.availableSources[0]).toMatchObject({
      title: 'Title of orders',
      description: undefined,
      uniqueCountKeyFields: [],
    });
    expect(dto.blendedFields[0]).toMatchObject({
      name: 'orders__amount',
      alias: 'Alias of amount',
      description: '',
    });
  });

  it('keeps every detail of a source with access', () => {
    const build = () =>
      level([source('users', true)], [field('users', 'email')], ['users__secret', 'own.secret']);

    expect(omitInaccessibleSourceDetails(build())).toEqual(build());
  });

  it('keeps the join text and keys of a direct join, which belong to the main Data Mart', () => {
    const dto = omitInaccessibleSourceDetails(
      level([source('orders', false), source('orders.items', false)], [])
    );

    expect(dto.availableSources.map(s => [s.joinDescription, s.mainGrainKeyFields])).toEqual([
      ['Join of orders', ['parent_id']],
      [undefined, []],
    ]);
  });

  it('omits the names that a Data Mart without access hides from reports', () => {
    const dto = omitInaccessibleSourceDetails(
      level(
        [source('orders', false), source('orders.line__items', false), source('users', true)],
        [],
        [
          'own_secret',
          'metrics.cost',
          'orders__secret',
          buildBlendedFieldUnifiedName('orders', 'payment.card'),
          'orders_line__items__margin',
          'users__secret',
        ]
      )
    );

    expect(dto.hiddenFieldNames).toEqual(['own_secret', 'metrics.cost', 'users__secret']);
  });

  it('keeps the names that Join Settings of the main Data Mart hide', () => {
    const dto = omitInaccessibleSourceDetails(
      level([source('orders', false)], [field('orders', 'city', true)], ['orders__city'])
    );

    expect(dto.blendedFields.map(f => f.name)).toEqual(['orders__city']);
    expect(dto.hiddenFieldNames).toEqual(['orders__city']);
  });
});
