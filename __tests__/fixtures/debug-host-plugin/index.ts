// A plugin with several commands, for DebugHost.load()/exec() tests.
// It stands in for the "baidu" site plugin these tests used to fetch from
// mpage's .xcli/plugins — a framework test must not depend on a product's
// plugin directory.
export default function (cli: any): void {
  const site = cli.createSite({
    name: 'debug-host-plugin',
    url: 'https://example.com',
  });

  // Every command navigates first, so a test can assert page.goto was called.
  for (const name of ['search', 'hotsearch', 'suggest', 'news']) {
    site.command(name, {
      description: `${name} on the example site`,
      handler: async (params: { query?: string }, ctx: { page?: any }) => {
        const page = ctx?.page;
        if (!page) {
          return { success: false, data: null, message: '需要浏览器页面', tips: [] };
        }
        await page.goto('https://example.com/' + name, { waitUntil: 'domcontentloaded' });
        const result = await page.evaluate(
          (q: string) => `results for ${q}`,
          (params as { query?: string }).query ?? ''
        );
        return { success: true, data: { result }, message: '', tips: [] };
      },
    });
  }
}
