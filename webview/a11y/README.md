# Webview Accessibility Gate

Playwright and axe-core scenarios for the `webview` package. They complement the
`eslint-plugin-jsx-a11y` rules and the dev-only runtime scan in `src/main.tsx`.

## What it checks

- Builds the webview into `test-results/a11y-dist` and serves it with `vite preview`
- Opens the app in Chromium via Playwright with a fake host (`hostFixture.ts`)
- Drives setup, discovery, generation, review, chat, publish and IntelliJ-assisted scenarios
  (`app.a11y.spec.ts`, `review.a11y.spec.ts`), including keyboard use and narrow layouts
- Runs axe-core and fails on any violation, whatever its impact

## Run locally

```bash
cd webview
npm install
npm run a11y:install
npm run test:a11y
```

## CI usage

`ci.yml` and `release.yml` run it after installing the browser. Use the same steps for a
deterministic run:

```bash
cd webview
npm ci
npx playwright install --with-deps chromium
npm run test:a11y
```


