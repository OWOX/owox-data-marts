import path from 'path';
import { fileURLToPath } from 'url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadGasClass } from '../../support/loadGasClass.js';
import { ShopifySource } from '../../../src/Sources/Shopify/Source.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const src = (...p) => path.join(__dirname, '../../../src', ...p);

// GAS-style files (`var X = ...`, no imports). Load order matters: DATA_TYPES is read at
// top level by ordersFields.js. AbstractSource and the Source itself are ES modules on this
// branch, so they are imported above instead of being vm-evaluated here.
loadGasClass(src('Constants/DataTypes.js'));
loadGasClass(src('Sources/Shopify/ShopifyAPIReference/ordersFields.js'));

const proto = ShopifySource.prototype;
const schema = { fields: globalThis.ordersFields };

describe('orders checkoutToken and cartToken', () => {
  it('requests both tokens as bare scalars', () => {
    expect(proto._buildQueryFields.call(proto, schema, ['id', 'checkoutToken', 'cartToken'])).toBe(
      'id checkoutToken cartToken'
    );
  });

  it('maps both tokens from the order node', () => {
    const node = { id: 'gid://shopify/Order/1', checkoutToken: 'a1b2c3d4', cartToken: 'e5f6a7b8' };
    expect(
      proto._normalizeFromSchema.call(proto, {
        node,
        schema,
        fields: ['id', 'checkoutToken', 'cartToken'],
      })
    ).toEqual({ id: 'gid://shopify/Order/1', checkoutToken: 'a1b2c3d4', cartToken: 'e5f6a7b8' });
  });

  it('yields null when the node omits checkoutToken', () => {
    // Key absent (not null): exercises the undefined -> _formatValue -> null path.
    const node = { id: 'gid://shopify/Order/2' };
    expect(
      proto._normalizeFromSchema.call(proto, { node, schema, fields: ['checkoutToken'] })
    ).toEqual({ checkoutToken: null });
  });
});

describe('orders lineItems discount fields', () => {
  it('requests the exact lineItems sub-selection including discount sets and allocations', () => {
    // Full-string match pins nesting; toContain would pass on wrong structure.
    expect(proto._buildQueryFields.call(proto, schema, ['lineItems'])).toBe(
      'lineItems(first: 250) { nodes { id name title sku vendor quantity currentQuantity ' +
        'originalUnitPriceSet { shopMoney { amount } } ' +
        'discountedUnitPriceSet { shopMoney { amount } } ' +
        'discountedUnitPriceAfterAllDiscountsSet { shopMoney { amount } } ' +
        'totalDiscountSet { shopMoney { amount } } ' +
        'discountAllocations { allocatedAmountSet { shopMoney { amount } } ' +
        'discountApplication { index __typename targetSelection ' +
        '... on DiscountCodeApplication { code } ' +
        '... on AutomaticDiscountApplication { title } ' +
        '... on ManualDiscountApplication { title } ' +
        '... on ScriptDiscountApplication { title } } } } }'
    );
  });

  it('requests the exact discountApplications sub-selection including index and typename', () => {
    expect(proto._buildQueryFields.call(proto, schema, ['discountApplications'])).toBe(
      'discountApplications(first: 20) { nodes { index __typename allocationMethod targetSelection targetType ' +
        'value { ... on MoneyV2 { amount currencyCode } ... on PricingPercentageValue { percentage } } ' +
        '... on DiscountCodeApplication { code } ' +
        '... on AutomaticDiscountApplication { title } ' +
        '... on ManualDiscountApplication { title description } ' +
        '... on ScriptDiscountApplication { title } } }'
    );
  });

  it('serializes line items with discount fields and nested allocations to JSON', () => {
    const lineItem = {
      id: 'gid://shopify/LineItem/111',
      quantity: 2,
      originalUnitPriceSet: { shopMoney: { amount: '25.0' } },
      discountedUnitPriceSet: { shopMoney: { amount: '22.5' } },
      discountedUnitPriceAfterAllDiscountsSet: { shopMoney: { amount: '20.25' } },
      totalDiscountSet: { shopMoney: { amount: '5.0' } },
      discountAllocations: [
        {
          allocatedAmountSet: { shopMoney: { amount: '5.0' } },
          discountApplication: {
            index: 0,
            __typename: 'AutomaticDiscountApplication',
            title: 'VIP',
          },
        },
        {
          allocatedAmountSet: { shopMoney: { amount: '4.5' } },
          discountApplication: { index: 1, __typename: 'DiscountCodeApplication', code: 'SAVE10' },
        },
      ],
    };
    const node = { lineItems: { nodes: [lineItem] } };

    const result = proto._normalizeFromSchema.call(proto, { node, schema, fields: ['lineItems'] });
    const parsed = JSON.parse(result.lineItems);

    expect(parsed).toHaveLength(1);
    expect(parsed[0].discountedUnitPriceAfterAllDiscountsSet.shopMoney.amount).toBe('20.25');
    expect(parsed[0].totalDiscountSet.shopMoney.amount).toBe('5.0');
    expect(parsed[0].discountAllocations).toHaveLength(2);
    expect(parsed[0].discountAllocations[1].allocatedAmountSet.shopMoney.amount).toBe('4.5');
    expect(parsed[0].discountAllocations[1].discountApplication.index).toBe(1);
    expect(parsed[0].discountAllocations[1].discountApplication.code).toBe('SAVE10');
  });

  it('keeps discountAllocations as an empty array when the line has no discounts', () => {
    const node = {
      lineItems: { nodes: [{ id: 'gid://shopify/LineItem/222', discountAllocations: [] }] },
    };
    const result = proto._normalizeFromSchema.call(proto, { node, schema, fields: ['lineItems'] });
    expect(JSON.parse(result.lineItems)[0].discountAllocations).toEqual([]);
  });
});

describe('orders order-level scalar and MoneyBag additions', () => {
  it('requests bare scalars and shopMoney sub-selections', () => {
    const queryFields = proto._buildQueryFields.call(proto, schema, [
      'number',
      'currentTotalPrice',
      'paymentGatewayNames',
    ]);
    expect(queryFields).toBe(
      'number currentTotalPriceSet { shopMoney { amount } } paymentGatewayNames'
    );
  });

  it('normalizes the new fields from an order node', () => {
    const node = {
      number: 1042,
      test: false,
      unpaid: true,
      paymentGatewayNames: ['shopify_payments', 'manual'],
      currentTotalPriceSet: { shopMoney: { amount: '99.00' } },
    };
    expect(
      proto._normalizeFromSchema.call(proto, {
        node,
        schema,
        fields: ['number', 'test', 'unpaid', 'paymentGatewayNames', 'currentTotalPrice'],
      })
    ).toEqual({
      number: 1042,
      test: false,
      unpaid: true,
      paymentGatewayNames: 'shopify_payments, manual',
      currentTotalPrice: '99.00',
    });
  });
});

const STORE_URL = 'https://example-store.myshopify.com/admin/api/2026-07/graphql.json';
const BAD_DOMAIN =
  'Shop Domain must be the myshopify.com address of your store, for example example-store.myshopify.com';

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const buildSource = shopDomain => {
  globalThis.LOG_LEVEL = { INFO: 'info' };
  const parameters = {
    ShopDomain: { value: shopDomain },
    AccessToken: { value: 'token' },
    InitialRetryDelay: { value: 1 },
  };
  return Object.assign(Object.create(proto), {
    context: { getParameter: name => parameters[name], log: () => {}, emit: () => {} },
  });
};

const ok = () => new Response('{"data":{}}');
const redirect = (status, location) => new Response(null, { status, headers: { location } });

describe('store address', () => {
  it.each([
    'example-store.myshopify.com',
    'https://example-store.myshopify.com/',
    'http://example-store.myshopify.com',
    'HTTPS://example-store.myshopify.com',
    '  example-store.myshopify.com  ',
  ])('accepts %j', async value => {
    globalThis.fetch = vi.fn(async () => ok());
    await buildSource(value)._graphqlRequest('{ shop { name } }');
    expect(globalThis.fetch.mock.calls.map(([url]) => url)).toEqual([STORE_URL]);
  });

  it('accepts any letter case', async () => {
    globalThis.fetch = vi.fn(async () => ok());
    await expect(
      buildSource('Example-Store.MyShopify.com')._graphqlRequest('{ shop { name } }')
    ).resolves.toEqual({ data: {} });
    expect(new URL(globalThis.fetch.mock.calls[0][0]).href).toBe(STORE_URL);
  });

  it.each([
    'www.example.org',
    '10.0.0.1',
    'example.org/path?x=',
    'example.org/#.myshopify.com',
    'example.org/.myshopify.com',
    'example-store.myshopify.com@example.org',
    'example-store.myshopify.com:8443',
    'example-store.myshopify.com/admin',
    'example-store.myshopify.com.example.org',
    'a.example-store.myshopify.com',
    '-store.myshopify.com',
    '.myshopify.com',
    'myshopify.com',
    'example-store.myshopify.com.',
    'example-store.myshopify.com\n.example.org',
    undefined,
  ])('refuses %j', async value => {
    globalThis.fetch = vi.fn(async () => ok());
    await expect(buildSource(value)._graphqlRequest('{ shop { name } }')).rejects.toHaveProperty(
      'message',
      BAD_DOMAIN
    );
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });
});

describe('redirects', () => {
  it('follows a redirect within the store with the same method and body', async () => {
    const moved = 'https://example-store.myshopify.com/moved';
    globalThis.fetch = vi
      .fn()
      .mockResolvedValueOnce(redirect(307, moved))
      .mockResolvedValueOnce(ok());

    await expect(
      buildSource('example-store.myshopify.com')._graphqlRequest('{ shop { name } }')
    ).resolves.toEqual({ data: {} });

    const [url, options] = globalThis.fetch.mock.calls[1];
    expect(url).toBe(moved);
    expect(options.method).toBe('POST');
    expect(options.body).toBe(JSON.stringify({ query: '{ shop { name } }' }));
  });

  it.each([
    'http://10.0.0.1',
    'https://example.org',
    'http://example-store.myshopify.com',
    'https://example-store.myshopify.com:8443',
    'https://renamed-store.myshopify.com',
  ])('refuses a redirect to %s and names only its origin', async origin => {
    globalThis.fetch = vi.fn(async () => redirect(301, `${origin}/path?key=value`));
    await expect(
      buildSource('example-store.myshopify.com')._graphqlRequest('{ shop { name } }')
    ).rejects.toHaveProperty(
      'message',
      `Shopify redirected the request to ${origin}. Check the Shop Domain.`
    );
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
  });
});
