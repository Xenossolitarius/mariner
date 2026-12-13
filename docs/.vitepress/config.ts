import { defineConfig, type DefaultTheme } from 'vitepress'

/** The sidebar of Getting Started and the guide: from the ways to use Mariner to running it in production */
const guide: DefaultTheme.SidebarItem[] = [
  {
    text: 'Start Here',
    items: [
      { text: 'Introduction', link: '/getting-started/' },
      { text: 'Ways to Use Mariner', link: '/getting-started/ways-to-use' },
      { text: 'Quick Start', link: '/getting-started/quick-start' },
      { text: 'Project Structure', link: '/getting-started/project-structure' },
    ],
  },
  {
    text: 'Concepts',
    items: [
      { text: 'Navigators', link: '/guide/navigators' },
      { text: 'Islands', link: '/guide/islands' },
      { text: 'Cargo (Server-Side Data)', link: '/guide/cargo' },
      { text: 'Imports Between Apps', link: '/guide/virtual-modules' },
      { text: 'Shared Dependencies', link: '/guide/shared-dependencies' },
      { text: 'Fleets', link: '/guide/fleets' },
    ],
  },
  {
    text: 'Across Apps',
    items: [
      { text: 'Lighthouse (Shared State)', link: '/guide/lighthouse' },
      { text: 'Helm (Navigation)', link: '/guide/helm' },
    ],
  },
  {
    text: 'Frameworks',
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
    text: 'Server Rendering',
    items: [
      { text: 'Overview', link: '/guide/server-rendering' },
      { text: 'Preparing an App', link: '/guide/ssr-apps' },
      { text: 'State, Routes and Forms', link: '/guide/ssr-state-and-routes' },
      {
        text: 'In Your Node Server',
        collapsed: false,
        items: [
          { text: 'Next.js', link: '/guide/next' },
          { text: 'Nuxt', link: '/guide/nuxt' },
          { text: 'Express', link: '/guide/express' },
          { text: 'Any Other Server', link: '/guide/ssr-your-server' },
        ],
      },
      {
        text: 'From Your Backend',
        collapsed: false,
        items: [
          { text: 'How It Works', link: '/guide/backends' },
          { text: 'Laravel', link: '/guide/laravel' },
          { text: 'Python', link: '/guide/python' },
          { text: 'Rails', link: '/guide/ruby' },
          { text: 'Spring Boot', link: '/guide/java' },
          { text: 'ASP.NET Core', link: '/guide/dotnet' },
          { text: 'Go', link: '/guide/go' },
          { text: 'Phoenix', link: '/guide/elixir' },
          { text: 'Axum', link: '/guide/rust' },
          { text: 'Any Other Language', link: '/guide/render-service' },
          { text: 'Cargo From the Backend', link: '/guide/ssr-cargo' },
        ],
      },
      { text: 'In Front of Your Site', link: '/guide/proxy' },
      { text: 'In the Build (Static Pages)', link: '/guide/prerendering' },
      { text: 'Streamed Pages', link: '/guide/ssr-streaming' },
      { text: 'Caching per Microfrontend', link: '/guide/ssr-caching' },
      { text: 'Running a Render Server', link: '/guide/ssr-production' },
    ],
  },
  {
    text: 'Develop',
    items: [
      { text: 'Configuration', link: '/guide/configuration' },
      { text: 'Environment Variables', link: '/guide/environment' },
      { text: 'Dev Server', link: '/guide/dev-server' },
      { text: 'Preview Pages', link: '/guide/preview' },
      { text: 'Type Generation', link: '/guide/type-generation' },
      { text: 'Constraints & Rules', link: '/guide/constraints' },
    ],
  },
  {
    text: 'Ship',
    items: [
      { text: 'Building for Production', link: '/guide/building' },
      { text: 'Serve Mode', link: '/guide/serve-mode' },
      { text: 'Releases, Rollback and Canary', link: '/guide/releases' },
      { text: 'Checking Imports Across Apps', link: '/guide/check' },
      { text: 'Import Maps', link: '/guide/import-maps' },
      { text: 'Content Security Policy', link: '/guide/csp' },
      { text: 'Nitro, Route Rules and Deploy', link: '/guide/nitro' },
      { text: 'Bun and Deno', link: '/guide/runtimes' },
    ],
  },
]

export default defineConfig({
  title: 'Mariner',
  description: 'Microfrontend framework built on Vite 8',
  base: '/mariner/',

  head: [['link', { rel: 'icon', type: 'image/svg+xml', href: '/mariner/logo.svg' }]],

  markdown: {
    // Template languages Shiki knows by another name, or only as the HTML around their tags
    languageAlias: { cshtml: 'razor', heex: 'html', ejs: 'html' },
    // Inline code may break at its spaces, never inside an option: `--no-release`, not `--no-` and `release`
    config(md) {
      const code = md.renderer.rules.code_inline!
      md.renderer.rules.code_inline = (...args) =>
        (code(...args) as string).replace(/(?<=[\s>])--?[a-zA-Z][\w-]*/g, '<span class="option">$&</span>')
    },
  },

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
      '/getting-started/': guide,
      '/guide/': guide,
      '/api/': [
        {
          text: 'API Reference',
          items: [
            { text: 'Overview', link: '/api/' },
            { text: 'Config', link: '/api/config' },
            { text: 'Fleet Config', link: '/api/fleet-config' },
          ],
        },
        {
          text: 'In the Browser',
          items: [
            { text: 'Navigator', link: '/api/navigator' },
            { text: 'Lighthouse', link: '/api/lighthouse' },
            { text: 'Helm', link: '/api/helm' },
          ],
        },
        {
          text: 'On the Server',
          items: [
            { text: 'The Handler', link: '/api/server/' },
            { text: 'Rendering', link: '/api/server/rendering' },
            { text: 'Endpoints', link: '/api/server/endpoints' },
            { text: 'The Proxy', link: '/api/server/proxy' },
            { text: 'Nitro', link: '/api/nitro' },
          ],
        },
        {
          text: 'CLI',
          items: [
            { text: 'Overview', link: '/api/cli/' },
            { text: 'sail create', link: '/api/cli/create' },
            { text: 'sail dev', link: '/api/cli/dev' },
            { text: 'sail build', link: '/api/cli/build' },
            { text: 'sail serve', link: '/api/cli/serve' },
            { text: 'Releases', link: '/api/cli/releases' },
            { text: 'Checks', link: '/api/cli/check' },
          ],
        },
        {
          text: 'Build Tools',
          items: [
            { text: 'Plugins', link: '/api/plugins' },
            { text: 'Constants', link: '/api/constants' },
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

    // The common tasks and the parts of "Advanced"
    outline: [2, 3],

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
