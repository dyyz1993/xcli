import { join } from 'path';
import { homedir } from 'os';
import type { CoreConfig } from './core.js';

export function createPaths(config: CoreConfig) {
  const configDir = join(homedir(), config.configDirName);
  return {
    configDir,
    sessionDir: join(configDir, 'sessions'),
    storageDir: join(configDir, 'storage'),
    daemonConfigPath: join(configDir, 'sessions', 'daemon.json'),
    daemonSocketPath: join(configDir, 'sessions', 'daemon.sock'),
  };
}

export function getEnvVar(config: CoreConfig, suffix: string): string {
  return `${config.envPrefix}_${suffix}`;
}

export function getDefaultPort(config: CoreConfig): number {
  return parseInt(process.env[getEnvVar(config, 'DAEMON_PORT')] || '8054', 10);
}
