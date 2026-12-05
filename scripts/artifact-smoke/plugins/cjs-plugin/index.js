// A built JavaScript plugin, CommonJS: it requires the framework, which Node
// allows for an ESM package on 20.19+ and 22.12+.
const framework = require('@dyyz1993/xcli-core');
const { fail, ok } = framework;
const { z } = require('zod');

const running = globalThis.__running;
globalThis.__who.cjs = {
  okSame: ok === running.ok,
  failSame: fail === running.fail,
  zod: typeof z.object,
};

module.exports = function (cli) {
  cli.createSite({ name: 'cjs' }).command('cjs-hello', {
    description: 'Say hello',
    parameters: z.object({ name: z.string().default('World') }),
    handler: async (params) =>
      params.name === 'nobody'
        ? fail('nobody to greet')
        : { message: `Hello from the CommonJS plugin, ${params.name}!` },
  });
};
