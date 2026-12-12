import { defineConfig } from 'vitepress'

export default defineConfig({
  title: 'Mariner',
  description: 'Microfrontend framework built on Vite 8',
  base: '/mariner/',

  head: [['link', { rel: 'icon', type: 'image/svg+xml', href: '/mariner/logo.svg' }]],

  themeConfig: {
    logo: '/logo.svg',

    nav: [
      { text: 'Guide', link: '/getting-started/' },
      { text: 'API Reference', link: '/api/' },
      { text: 'Examples', link: '/examples/showcase' },
      // The Harbor showcase is not a VitePress page (scripts/build-showcase.mjs copies it into the build afterwards): a
      // target makes VitePress's router leave the link to the browser, a full page load of /mariner/showcase/
      { text: 'Live Demo', link: '/showcase/', target: '_self' },
      {
        text: 'Links',
        items: [
          { text: 'GitHub', link: 'https://github.com/Xenossolitarius/mariner' },
          { text: 'npm', link: 'https://www.npmjs.com/package/mariner-fe' },
          { text: 'Changelog', link: 'https://github.com/Xenossolitarius/mariner/blob/main/CHANGELOG.md' },
        ],
      },
    ],

    sidebar: {
      '/getting-started/': [
        {
          text: 'Getting Started',
          items: [
            { text: 'Introduction', link: '/getting-started/' },
            { text: 'Quick Start', link: '/getting-started/quick-start' },
            { text: 'Project Structure', link: '/getting-started/project-structure' },
          ],
        },
        {
          text: 'Core Concepts',
          items: [
            { text: 'Navigators', link: '/guide/navigators' },
            { text: 'Islands', link: '/guide/islands' },
            { text: 'Preview Pages', link: '/guide/preview' },
            { text: 'Virtual Modules', link: '/guide/virtual-modules' },
            { text: 'Fleets', link: '/guide/fleets' },
            { text: 'Cargo', link: '/guide/cargo' },
            { text: 'Lighthouse (Shared State)', link: '/guide/lighthouse' },
            { text: 'Helm (Navigation Across Apps)', link: '/guide/helm' },
            { text: 'Shared Dependencies', link: '/guide/shared-dependencies' },
            { text: 'Serve Mode', link: '/guide/serve-mode' },
          ],
        },
        {
          text: 'Framework Guides',
          items: [
            { text: 'Vue', link: '/guide/vue' },
            { text: 'React', link: '/guide/react' },
            { text: 'Preact', link: '/guide/preact' },
            { text: 'Svelte', link: '/guide/svelte' },
            { text: 'Solid', link: '/guide/solid' },
            { text: 'Lit', link: '/guide/lit' },
          ],
        },
        {
          text: 'Advanced',
          items: [
            { text: 'Configuration', link: '/guide/configuration' },
            { text: 'Environment Variables', link: '/guide/environment' },
            { text: 'Type Generation', link: '/guide/type-generation' },
            { text: 'Dev Server Architecture', link: '/guide/dev-server' },
            { text: 'Building for Production', link: '/guide/building' },
            { text: 'Import Maps', link: '/guide/import-maps' },
            { text: 'Releases, Rollback and Canary', link: '/guide/releases' },
            { text: 'Nitro, Route Rules and Deploy', link: '/guide/nitro' },
            { text: 'Bun and Deno', link: '/guide/runtimes' },
            { text: 'Server Rendering', link: '/guide/server-rendering' },
            { text: 'Laravel', link: '/guide/laravel' },
            { text: 'Express', link: '/guide/express' },
            { text: 'Next.js', link: '/guide/next' },
            { text: 'Nuxt', link: '/guide/nuxt' },
            { text: 'Python', link: '/guide/python' },
            { text: 'Spring Boot', link: '/guide/java' },
            { text: 'ASP.NET Core', link: '/guide/dotnet' },
            { text: 'Rails', link: '/guide/ruby' },
            { text: 'Go', link: '/guide/go' },
            { text: 'Phoenix', link: '/guide/elixir' },
            { text: 'Axum', link: '/guide/rust' },
            { text: 'Mariner in Front of the Site', link: '/guide/proxy' },
            { text: 'Checking Imports Across Apps', link: '/guide/check' },
            { text: 'Content Security Policy', link: '/guide/csp' },
            { text: 'Constraints & Rules', link: '/guide/constraints' },
          ],
        },
      ],
      '/guide/': [
        {
          text: 'Getting Started',
          items: [
            { text: 'Introduction', link: '/getting-started/' },
            { text: 'Quick Start', link: '/getting-started/quick-start' },
            { text: 'Project Structure', link: '/getting-started/project-structure' },
          ],
        },
        {
          text: 'Core Concepts',
          items: [
            { text: 'Navigators', link: '/guide/navigators' },
            { text: 'Islands', link: '/guide/islands' },
            { text: 'Preview Pages', link: '/guide/preview' },
            { text: 'Virtual Modules', link: '/guide/virtual-modules' },
            { text: 'Fleets', link: '/guide/fleets' },
            { text: 'Cargo', link: '/guide/cargo' },
            { text: 'Lighthouse (Shared State)', link: '/guide/lighthouse' },
            { text: 'Helm (Navigation Across Apps)', link: '/guide/helm' },
            { text: 'Shared Dependencies', link: '/guide/shared-dependencies' },
            { text: 'Serve Mode', link: '/guide/serve-mode' },
          ],
        },
        {
          text: 'Framework Guides',
          items: [
            { text: 'Vue', link: '/guide/vue' },
            { text: 'React', link: '/guide/react' },
            { text: 'Preact', link: '/guide/preact' },
            { text: 'Svelte', link: '/guide/svelte' },
            { text: 'Solid', link: '/guide/solid' },
            { text: 'Lit', link: '/guide/lit' },
          ],
        },
        {
          text: 'Advanced',
          items: [
            { text: 'Configuration', link: '/guide/configuration' },
            { text: 'Environment Variables', link: '/guide/environment' },
            { text: 'Type Generation', link: '/guide/type-generation' },
            { text: 'Dev Server Architecture', link: '/guide/dev-server' },
            { text: 'Building for Production', link: '/guide/building' },
            { text: 'Import Maps', link: '/guide/import-maps' },
            { text: 'Releases, Rollback and Canary', link: '/guide/releases' },
            { text: 'Nitro, Route Rules and Deploy', link: '/guide/nitro' },
            { text: 'Bun and Deno', link: '/guide/runtimes' },
            { text: 'Server Rendering', link: '/guide/server-rendering' },
            { text: 'Laravel', link: '/guide/laravel' },
            { text: 'Express', link: '/guide/express' },
            { text: 'Next.js', link: '/guide/next' },
            { text: 'Nuxt', link: '/guide/nuxt' },
            { text: 'Python', link: '/guide/python' },
            { text: 'Spring Boot', link: '/guide/java' },
            { text: 'ASP.NET Core', link: '/guide/dotnet' },
            { text: 'Rails', link: '/guide/ruby' },
            { text: 'Go', link: '/guide/go' },
            { text: 'Phoenix', link: '/guide/elixir' },
            { text: 'Axum', link: '/guide/rust' },
            { text: 'Mariner in Front of the Site', link: '/guide/proxy' },
            { text: 'Checking Imports Across Apps', link: '/guide/check' },
            { text: 'Content Security Policy', link: '/guide/csp' },
            { text: 'Constraints & Rules', link: '/guide/constraints' },
          ],
        },
      ],
      '/api/': [
        {
          text: 'API Reference',
          items: [
            { text: 'Overview', link: '/api/' },
            { text: 'Config', link: '/api/config' },
            { text: 'Navigator', link: '/api/navigator' },
            { text: 'Lighthouse', link: '/api/lighthouse' },
            { text: 'Helm', link: '/api/helm' },
            { text: 'Plugins', link: '/api/plugins' },
            { text: 'Server', link: '/api/server' },
            { text: 'Nitro', link: '/api/nitro' },
            { text: 'Constants', link: '/api/constants' },
            { text: 'CLI', link: '/api/cli' },
          ],
        },
      ],
      '/examples/': [
        {
          text: 'Examples',
          items: [
            { text: 'Showcase: Harbor', link: '/examples/showcase' },
            { text: 'Vue App', link: '/examples/vue-app' },
            { text: 'React App', link: '/examples/react-app' },
            { text: 'Shared State', link: '/examples/shared-state' },
            { text: 'Cargo Data', link: '/examples/cargo-data' },
          ],
        },
      ],
    },

    socialLinks: [{ icon: 'github', link: 'https://github.com/Xenossolitarius/mariner' }],

    search: { provider: 'local' },

    editLink: {
      pattern: 'https://github.com/Xenossolitarius/mariner/edit/main/docs/:path',
      text: 'Edit this page on GitHub',
    },

    footer: {
      message: 'Released under the MIT License.',
    },
  },
})
