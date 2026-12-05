import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  createPaths,
  getEnvVar,
  getDefaultPort,
} from '../../src/constants.js';
import type { CoreConfig } from '../../src/core.js';
import { join } from 'path';
import { homedir } from 'os';

function makeConfig(overrides?: Partial<CoreConfig>): CoreConfig {
  return {
    name: 'test',
    version: '0.0.1',
    description: 'test',
    configDirName: '.test-cli',
    envPrefix: 'TEST_CLI',
    pluginDirs: [],
    ...overrides,
  };
}

describe('constants — createPaths', () => {
  it('should create paths with custom configDirName', () => {
    const config = makeConfig({ configDirName: '.my-cli' });
    const paths = createPaths(config);
    expect(paths.configDir).toBe(join(homedir(), '.my-cli'));
    expect(paths.sessionDir).toBe(join(homedir(), '.my-cli', 'sessions'));
    expect(paths.storageDir).toBe(join(homedir(), '.my-cli', 'storage'));
    expect(paths.daemonConfigPath).toBe(join(homedir(), '.my-cli', 'sessions', 'daemon.json'));
    expect(paths.daemonSocketPath).toBe(join(homedir(), '.my-cli', 'sessions', 'daemon.sock'));
  });

  it('should use the configDirName from the config', () => {
    const config = makeConfig();
    const paths = createPaths(config);
    expect(paths.configDir).toBe(join(homedir(), '.test-cli'));
  });
});

describe('constants — getEnvVar', () => {
  it('should construct env var with prefix', () => {
    const config = makeConfig({ envPrefix: 'MYAPP' });
    expect(getEnvVar(config, 'PORT')).toBe('MYAPP_PORT');
  });

  it('should use the prefix from the config', () => {
    const config = makeConfig();
    expect(getEnvVar(config, 'DEBUG')).toBe('TEST_CLI_DEBUG');
  });
});

describe('constants — getDefaultPort', () => {
  const origEnv = process.env.TEST_CLI_DAEMON_PORT;

  beforeEach(() => {
    delete process.env.TEST_CLI_DAEMON_PORT;
  });

  afterEach(() => {
    if (origEnv !== undefined) {
      process.env.TEST_CLI_DAEMON_PORT = origEnv;
    } else {
      delete process.env.TEST_CLI_DAEMON_PORT;
    }
  });

  it('should return default port when env var not set', () => {
    const config = makeConfig();
    expect(getDefaultPort(config)).toBe(8054);
  });

  it('should return port from env var when set', () => {
    process.env.TEST_CLI_DAEMON_PORT = '9999';
    const config = makeConfig();
    expect(getDefaultPort(config)).toBe(9999);
  });

  it('should use custom prefix for env var', () => {
    process.env.MYAPP_DAEMON_PORT = '3000';
    const config = makeConfig({ envPrefix: 'MYAPP' });
    expect(getDefaultPort(config)).toBe(3000);
    delete process.env.MYAPP_DAEMON_PORT;
  });
});
