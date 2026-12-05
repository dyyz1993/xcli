// A plugin as the scaffold writes it — a type import and zod — that also
// imports the framework at run time.
import type { XCLIAPI } from '@dyyz1993/xcli-core';
import { fail, ok } from '@dyyz1993/xcli-core';
import { z } from 'zod/v4';

export default function (cli: XCLIAPI): void {
  const running = (globalThis as Record<string, Record<string, unknown>>).__running;
  const who = (globalThis as Record<string, Record<string, unknown>>).__who;
  who.ts = {
    okSame: ok === running.ok,
    failSame: fail === running.fail,
    zod: typeof z.object,
  };

  cli.createSite({ name: 'ts' }).command('ts-hello', {
    description: 'Say hello',
    parameters: z.object({ name: z.string().default('World') }),
    handler: async (params) =>
      params.name === 'nobody'
        ? fail('nobody to greet')
        : { message: `Hello from the TypeScript plugin, ${params.name}!` },
  });
}
