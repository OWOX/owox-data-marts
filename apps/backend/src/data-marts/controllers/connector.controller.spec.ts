jest.mock('../../idp', () => {
  const noop = () => () => undefined;
  return {
    Auth: noop,
    AuthContext: noop,
    RejectApiKeyAuth: noop,
    RejectPluginAuth: noop,
    Role: { editor: () => 'editor', viewer: () => 'viewer', none: () => 'none' },
  };
});

import { EventEmitter } from 'node:events';
import { AuthorizationError } from '@owox/idp-protocol';
import { ConnectorController } from './connector.controller';

function createController(result: { options: unknown[]; truncated: boolean }) {
  const preview = { run: jest.fn().mockResolvedValue(result) };
  const mapper = { toFieldOptionsResponse: jest.fn((options: unknown[]) => options) };
  const controller = new ConnectorController(
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    preview as never,
    mapper as never,
    {} as never,
    {} as never
  );
  const response = Object.assign(new EventEmitter(), {
    setHeader: jest.fn(),
    writableFinished: false,
  });
  return { controller, preview, response };
}

const context = { projectId: 'project-1' } as never;
const body = { field: 'AccountId', configuration: {}, dataMartId: 'dm-1', version: 3 };

describe('ConnectorController.previewConnectorFieldOptions', () => {
  it('sets X-Options-Truncated and keeps the body an array', async () => {
    const { controller, preview, response } = createController({
      options: [{ value: 'a', label: 'A' }],
      truncated: true,
    });

    const result = await controller.previewConnectorFieldOptions(
      context,
      'AcmeApi',
      body,
      response as never
    );

    expect(result).toEqual([{ value: 'a', label: 'A' }]);
    expect(response.setHeader).toHaveBeenCalledWith('X-Options-Truncated', 'true');
    expect(preview.run).toHaveBeenCalledWith(
      context,
      'AcmeApi',
      'AccountId',
      {},
      'dm-1',
      3,
      expect.any(AbortSignal)
    );
  });

  it('sends no header when the list is complete', async () => {
    const { controller, response } = createController({ options: [], truncated: false });

    await controller.previewConnectorFieldOptions(context, 'AcmeApi', body, response as never);

    expect(response.setHeader).not.toHaveBeenCalled();
  });

  it('aborts the list when the response closes before it is sent', async () => {
    const { controller, preview, response } = createController({ options: [], truncated: false });

    await controller.previewConnectorFieldOptions(context, 'AcmeApi', body, response as never);
    const signal = preview.run.mock.calls[0][6] as AbortSignal;
    expect(signal.aborted).toBe(false);

    response.emit('close');
    expect(signal.aborted).toBe(true);
  });

  it('does not abort after the response finished', async () => {
    const { controller, preview, response } = createController({ options: [], truncated: false });

    await controller.previewConnectorFieldOptions(context, 'AcmeApi', body, response as never);
    response.writableFinished = true;
    response.emit('close');

    expect((preview.run.mock.calls[0][6] as AbortSignal).aborted).toBe(false);
  });

  describe('with a plugin runtime token', () => {
    const plugin = { projectId: 'project-1', authFlow: 'plugin' } as never;

    it.each(['SpreadsheetId', 'SheetName'])('lists Google Sheets %s', async field => {
      const { controller, preview, response } = createController({
        options: [],
        truncated: false,
      });

      await controller.previewConnectorFieldOptions(
        plugin,
        'GoogleSheets',
        { ...body, field },
        response as never
      );

      expect(preview.run).toHaveBeenCalledWith(
        plugin,
        'GoogleSheets',
        field,
        {},
        'dm-1',
        3,
        expect.any(AbortSignal)
      );
    });

    it.each([
      ['FacebookMarketing', 'AccountIDs'],
      ['AcmeApi', 'AccountId'],
      ['GoogleSheets', 'Range'],
    ])('refuses the %s %s list with the 403 of a refused plugin token', async (name, field) => {
      const { controller, preview, response } = createController({
        options: [],
        truncated: false,
      });

      const call = controller.previewConnectorFieldOptions(
        plugin,
        name,
        { ...body, field },
        response as never
      );

      await expect(call).rejects.toBeInstanceOf(AuthorizationError);
      await expect(call).rejects.toThrow(
        'Plugin runtime authentication is not allowed for this endpoint'
      );
      expect(preview.run).not.toHaveBeenCalled();
    });
  });
});
