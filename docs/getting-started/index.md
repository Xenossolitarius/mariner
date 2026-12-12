# Introduction

Mariner is an open-source microfrontend framework built on [Vite 8](https://vite.dev/) (Rolldown). Each microfrontend is an app of its own, in Vue, React, Preact, Svelte, Solid, Lit or plain JavaScript, built and deployed on its own. Mariner puts any number of them on one page and lets them work together.

## How You Use It

You keep your page, and Mariner adds apps to it, in one of six ways:

- [An island tag](./ways-to-use#_1-an-island-tag), `<mariner-island name="app1">`, in any HTML page
- [A script of your own](./ways-to-use#_2-mounted-from-javascript) that mounts the app where and when you like
- [HTML from the build](./ways-to-use#_3-html-from-the-build), a file your page includes
- [Your Node server](./ways-to-use#_4-your-node-server-renders) renders the apps into its pages: Next.js, Nuxt, Express
- [Your backend](./ways-to-use#_5-your-backend-calls-mariner) asks a Mariner server for the apps' HTML: Laravel, Rails, Django, Spring Boot and others
- [Mariner in front of your site](./ways-to-use#_6-mariner-in-front-of-your-site) renders the apps into its pages as they pass

The first two run in the browser only. The other four put the app's HTML on the page first, which is experimental. The first three need nothing but a static host. [Ways to Use Mariner](./ways-to-use) compares them and helps you pick.

## Why Mariner?

Traditional microfrontend setups require complex build tooling, shared dependency management, and custom module federation configurations. Mariner simplifies this by leveraging Vite's native dev server and build pipeline:

- **Framework-agnostic** -- build each microfrontend with the framework its team prefers, and compose them freely.
- **Dependency isolation** -- each app gets its own Vite dev server in development, so different apps can use different versions of the same dependency without conflict.
- **Virtual module imports** -- apps import from other apps using the `navigator:<appname>` syntax, making cross-app communication explicit and type-safe.
- **Independent releases** -- build and deploy one app without the others, roll it back, or give a new release to some of the visitors first.

## Prerequisites

- **Node.js 22.19+, 24.11+ or 26+** (`^22.19.0 || ^24.11.0 || >=26.0.0`)
- **pnpm** is the recommended package manager, especially for monorepo setups

## Installation

Install the `mariner-fe` package in your project:

```bash
npm install mariner-fe
```

Or with pnpm:

```bash
pnpm add mariner-fe
```

::: info Peer Dependencies
Mariner requires Vite 8 as a peer dependency:

```bash
pnpm add vite
```

Each app also installs its own framework (`vue`, or `react` and `react-dom`, and so on). They are optional peer dependencies, each needed only by its own adapter.
:::

## What You Get

The `mariner-fe` package provides:

- **A CLI** (`sail create`, `sail dev`, `sail build`, `sail serve`, `sail check`, `sail doctor`) for creating, developing, building, and serving microfrontends, checking that the apps' imports of each other still match before a deploy, and checking the workspace.
- **Config helpers** like `defineMarinerConfig()` for type-safe app configuration.
- **Navigator adapters** for Vue, React, Preact, Svelte, Solid and Lit: `createVueNavigator()` (`mariner-fe/navigator/vue`) and its siblings turn a component into a navigator a page can mount, update and unmount, as many times as it likes. An app that fails shows its fallback and reports a `mariner:error` event instead of breaking the page.
- **App islands**: `<mariner-island name="app1">` mounts an app from any HTML page, server-rendered or static, with one script tag. See [Islands](../guide/islands).
- **Lighthouse** (`mariner-fe/lighthouse`): shared state and events for every app on the page and the host page, whatever the framework, one small core per page. See [Lighthouse](../guide/lighthouse).
- **Helm, the page router** (`mariner-fe/helm`): one history for every app on the page, with vue-router, React Router, TanStack Router or a plain table of routes; links across apps by name, typed and checked. See [Helm](../guide/helm).
- **Server rendering** (experimental): a render service for your Node server or any backend, and a proxy that stands in front of a site. See [Server Rendering](../guide/server-rendering).
- **Fleet mode** for orchestrating multiple apps together during development and builds.

## Next Steps

- [Ways to Use Mariner](./ways-to-use): pick how the apps get onto your page.
- [Quick Start](./quick-start): create your first microfrontend.
