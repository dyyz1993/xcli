// A built JavaScript plugin, ESM: the framework and zod resolve from the
// plugins directory, as Node resolves any import.
import * as framework from '@dyyz1993/xcli-core';
import { z } from 'zod/v4';

const running = globalThis.__running;
globalThis.__who.esm = {
  okSame: framework.ok === running.ok,
  failSame: framework.fail === running.fail,
  zod: typeof z.object,
};

export default function (cli) {
  cli.createSite({ name: 'esm' }).command('esm-hello', {
    description: 'Say hello',
    parameters: z.object({ name: z.string().default('World') }),
    handler: async (params) =>
      params.name === 'nobody'
        ? framework.fail('nobody to greet')
        : { message: `Hello from the ESM plugin, ${params.name}!` },
  });
}
