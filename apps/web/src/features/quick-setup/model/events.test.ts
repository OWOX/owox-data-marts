import { describe, expect, it, vi } from 'vitest';
import { goalParams, trackQuickSetup } from './events';
import type { QuickSetupState } from './types';

const trackEvent = vi.hoisted(() => vi.fn());
vi.mock('../../../utils/data-layer', () => ({ trackEvent }));
const connectorInfo = vi.hoisted(() => vi.fn());
vi.mock('../../connectors/shared/utils', () => ({ getConnectorInfoByName: connectorInfo }));

describe('trackQuickSetup', () => {
  it('maps the step to the label and the Data Mart to the context', () => {
    const params = {
      step: 'source',
      sourceKind: 'connector',
      connector: 'FacebookMarketing',
      destinationKinds: ['email' as const],
      dataMartId: 'dm1',
    };
    trackQuickSetup('step_completed', params);

    expect(trackEvent).toHaveBeenCalledWith({
      event: 'quick_setup',
      category: 'quick_setup',
      action: 'step_completed',
      label: 'source',
      context: 'dm1',
      details: JSON.stringify(params),
    });
  });

  it('sends null label and context when they are absent', () => {
    trackQuickSetup('started', {});

    expect(trackEvent).toHaveBeenLastCalledWith(
      expect.objectContaining({ action: 'started', label: null, context: null, details: '{}' })
    );
  });
});

describe('goalParams', () => {
  const state = (connectorName: string): QuickSetupState => ({
    goal: { sourceKind: 'connector', connectorName, destinationKinds: ['email'] },
    ids: {
      dataMartId: 'dm1',
      credentialIds: {},
      destinationIds: {},
      reportIds: {},
      triggerIds: [],
    },
    handoffs: {},
  });

  it('names a bundled connector', async () => {
    connectorInfo.mockResolvedValue({ name: 'FacebookMarketing' });
    expect(await goalParams(state('FacebookMarketing'))).toEqual({
      sourceKind: 'connector',
      connector: 'FacebookMarketing',
      destinationKinds: ['email'],
      dataMartId: 'dm1',
    });
  });

  it('sends a custom connector by id, not by name', async () => {
    connectorInfo.mockResolvedValue({ name: 'my-crm', isCustom: true, id: 'cc1' });
    const params = await goalParams(state('my-crm'));
    expect(params).toMatchObject({ isCustom: true, connectorId: 'cc1' });
    expect(JSON.stringify(params)).not.toContain('my-crm');
  });

  it('sends no connector name when the connector cannot be found', async () => {
    connectorInfo.mockRejectedValue(new Error('offline'));
    expect(JSON.stringify(await goalParams(state('my-crm')))).not.toContain('my-crm');
  });
});
