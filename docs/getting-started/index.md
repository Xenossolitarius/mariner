# Introduction

Mariner puts several apps on one page. Each app is called a **microfrontend**: it has its own code, its own framework and its own releases, usually because it has its own team. Your page stays yours, and Mariner adds the apps to it.

<Diagram label="A shop page made of three apps: the header in plain JavaScript, the catalog in Vue and the orders in React. Each comes from its own folder, built by its own team.">
  <Flow>
    <div class="m-column">
      <Box kind="header" title="header" note="JavaScript" />
      <Box kind="catalog" title="catalog" note="Vue" />
      <Box kind="orders" title="orders" note="React" />
    </div>
    <Arrow label="sail build" />
    <Box kind="mariner" title="Small modules" note="one per app, plain files on any host" />
    <Arrow label="one tag each" />
    <PageSketch url="shop.example.com" />
  </Flow>
<template #caption>

The same three apps are in every picture of these docs. Indigo is Mariner, grey is yours.

</template>
</Diagram>

You need it when a page grows past one team or one framework: a shop whose checkout is React and whose catalog is Vue, a Laravel site that gets its first interactive parts, a dashboard that ten teams add to. For one app by one team, plain [Vite](https://vite.dev/) is enough.

## What You Work With

| You write                                                                                      | It is                                                                        |
| ---------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| An app                                                                                         | A component in Vue, React, Preact, Svelte, Solid or Lit, or plain JavaScript |
| [`mariner.config.ts`](./project-structure#mariner-config-ts)                                   | The app's name and its Vite plugins                                          |
| [`navigator.ts`](../guide/navigators)                                                          | How a page starts the app, usually one line                                  |
| [`cargo.ts`](../guide/cargo), if it needs data                                                 | A function that runs on the server and fetches it                            |
| [`<mariner-island>`](../guide/islands) on your page, or one of the [other ways](./ways-to-use) | Where the app goes                                                           |

Mariner gives you the rest with one command line tool, `sail`: `sail dev` runs the apps while you work, `sail build` builds them, `sail serve` serves them, and `sail check` tells you before a deploy whether two apps still fit together.

## Why Mariner

- **Any framework.** Each team uses the one it prefers, and the apps run side by side.
- **No shared dependency trouble.** Each app has its own dependencies. Two apps can use two versions of the same package, or [share one copy](../guide/shared-dependencies) when that saves the visitor a download.
- **Releases of your own.** Build and deploy one app without the others, [roll it back](../guide/releases), or give a new version to a few visitors first.
- **The apps can work together.** They can [share state](../guide/lighthouse), [links and the Back button](../guide/helm), and [each other's code](../guide/virtual-modules), with types.
- **An app that fails stays small.** The rest of the page goes on, and the app's place shows what you put there.

## Install

You need **Node.js 22.19+, 24.11+ or 26+**, and Vite 8 beside Mariner:

::: code-group

```bash [pnpm]
pnpm add mariner-fe vite
```

```bash [npm]
npm install mariner-fe vite
```

:::

You can skip this for a new app: [`sail create`](./quick-start) writes one with everything it needs. Each app installs its own framework (`vue`, or `react` and `react-dom`, and so on). pnpm is recommended for a monorepo, and Mariner runs on [Bun and Deno](../guide/runtimes) too.

## Next

- [Quick Start](./quick-start): an app on a page in five minutes.
- [Ways to Use Mariner](./ways-to-use): how the apps get onto your real page.
- [The live demo](../examples/showcase): a shop made of six apps, with a panel that shows what Mariner does.
