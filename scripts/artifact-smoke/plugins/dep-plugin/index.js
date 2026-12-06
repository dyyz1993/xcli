// A plugin that imports a package of its own, which the installer installs
// only when asked to (`installDependencies`). The spec is written into the
// copy artifact-smoke makes of this plugin: it names a tarball packed at run time.
import pad from 'smoke-pad';

export default function (cli) {
  cli.createSite({ name: 'dep' }).command('dep-hello', {
    description: 'Say hello, padded by the dependency',
    handler: async () => ({ message: pad(`Hello from the plugin with a dependency`, 48) }),
  });
}
