# Introduction

Mariner is an open-source microfrontend framework built on [Vite 8](https://vite.dev/) (Rolldown). It is framework-agnostic, supporting Vue, React, and plain JavaScript microfrontends with backend template integration and app islands.

## Why Mariner?

Traditional microfrontend setups require complex build tooling, shared dependency management, and custom module federation configurations. Mariner simplifies this by leveraging Vite's native dev server and build pipeline:

- **Framework-agnostic** -- build microfrontends with Vue, React, or vanilla JS, and compose them freely.
- **Dependency isolation** -- each app gets its own Vite dev server in development, so different apps can use different versions of the same dependency without conflict.
- **Virtual module imports** -- apps import from other apps using the `navigator:<appname>` syntax, making cross-app communication explicit and type-safe.
- **Zero HTTP framework overhead** -- the dev server runs on raw `node:http` with no Express, Koa, or connect dependency.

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

A Vue app also installs `vue`, a React app `react` and `react-dom`: they are optional peer dependencies, each needed only by its own adapter.
:::

## What You Get

The `mariner-fe` package provides:

- **A CLI** (`sail create`, `sail dev`, `sail build`, `sail serve`, `sail check`, `sail doctor`) for creating, developing, building, and serving microfrontends, checking that the apps' imports of each other still match before a deploy, and checking the workspace.
- **Config helpers** like `defineMarinerConfig()` for type-safe app configuration.
- **Navigator adapters**: `createVueNavigator()` (`mariner-fe/navigator/vue`) and `createReactNavigator()` (`mariner-fe/navigator/react`) turn a component into a navigator a page can mount, update and unmount, as many times as it likes. An app that fails shows its fallback and reports a `mariner:error` event instead of breaking the page.
- **App islands**: `<mariner-island name="app1">` mounts an app from any HTML page, server-rendered or static, with one script tag. See [Islands](../guide/islands).
- **Lighthouse** (`mariner-fe/lighthouse`): shared state and events for every app on the page and the host page, in Vue, React or plain JavaScript, one small core per page. See [Lighthouse](../guide/lighthouse).
- **Helm, the page router** (`mariner-fe/helm`): one history for every app on the page, with vue-router, React Router or a plain table of routes; links across apps by name, typed and checked. See [Helm](../guide/helm).
- **Fleet mode** for orchestrating multiple apps together during development and builds.

## Next Steps

Head to the [Quick Start](./quick-start) to create your first microfrontend with Mariner.
