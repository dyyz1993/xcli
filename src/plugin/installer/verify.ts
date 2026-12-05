import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

export interface PluginVerifyResult {
  valid: boolean;
  error?: string;
  warnings?: string[];
}

export interface VerifyPluginOptions {
  /**
   * package.json 内 metadata 字段名。
   * - 默认 `'xcli'`：通用消费者无需配置
   * - 使用自定义字段名的产品，传自己的字段名即可
   */
  metadataField?: string;
}

/**
 * Verify that `dir` looks like a valid plugin directory.
 *
 * Checks for an `index.ts` or `index.js` entry point. When `package.json`
 * exists, the parser checks for the presence of the metadata field specified
 * by `options.metadataField` (default `'xcli'`). Returns warnings instead of
 * failing for metadata issues.
 *
 * 消费者可通过 `options.metadataField` 自定义字段名：
 * - 通用消费者：默认 `'xcli'`
 * - 已有自己的字段名的产品：传该字段名，兼容现有插件
 */
export function verifyPlugin(dir: string, options: VerifyPluginOptions = {}): PluginVerifyResult {
  const metadataField = options.metadataField ?? 'xcli';
  const warnings: string[] = [];

  const indexPath = resolve(dir, 'index.ts');
  if (!existsSync(indexPath)) {
    const indexJs = resolve(dir, 'index.js');
    if (!existsSync(indexJs)) {
      return { valid: false, error: 'No index.ts or index.js entry point found', warnings };
    }
  }

  const pkgPath = resolve(dir, 'package.json');
  if (!existsSync(pkgPath)) {
    warnings.push('No package.json found');
  } else {
    try {
      const pkg = JSON.parse(readFileSync(pkgPath, 'utf-8')) as Record<string, unknown>;
      if (!pkg[metadataField]) {
        warnings.push(`No ${metadataField} metadata in package.json`);
      }
    } catch {
      warnings.push('Invalid package.json');
    }
  }

  return { valid: true, warnings };
}
