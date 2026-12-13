# Contributing

Use a patched Node.js 24 LTS runtime and synthetic data. Report which development environment and DHCP declaration or message format your change addresses. Keep raw production records and deployment-specific configuration out of issues, pull requests and test artifacts.

~~~sh
npm ci --ignore-scripts
npm run check
npm test
npx --no-install playwright-core install chromium
npm run test:browser
~~~

Run the browser checks when changing UI, authentication or export flows. On Windows they use the installed Microsoft Edge by default. Set `PLAYWRIGHT_CHANNEL` to an installed supported Chromium channel if you need a specific browser. To regenerate synthetic README images, use `npm run test:browser -- --screenshots`.

Keep HTTP responses and exports within bounded query sizes. Preserve read-only input access, locale parity and tenant/source boundaries. For a parser change, include a minimal synthetic fixture and a regression test. Add release-facing behavior changes to the changelog. See [locale pack maintenance](docs/translations.md) for UI text changes.
