import { expect } from 'chai';

import { flagsToEnvVars } from '../../src/commands/base.js';

describe('flagsToEnvVars', () => {
  it('sets the variable each flag stands for', () => {
    expect(
      flagsToEnvVars({ host: '0.0.0.0', 'log-format': 'json', port: 8080, 'web-enabled': true })
    ).to.deep.equal({ HOST: '0.0.0.0', LOG_FORMAT: 'json', PORT: 8080, WEB_ENABLED: true });
  });
});
