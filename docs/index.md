---
layout: home

hero:
  name: Mariner
  text: Microfrontend Framework
  tagline: Put apps from any team, in any framework, on one page. Built on Vite 8.
  actions:
    - theme: brand
      text: Get Started
      link: /getting-started/
    - theme: alt
      text: Ways to Use It
      link: /getting-started/ways-to-use
    # The Harbor showcase, copied into the build after VitePress: a target, so the router leaves it to the browser
    - theme: alt
      text: Live Demo
      link: /showcase/
      target: _self
    - theme: alt
      text: API Reference
      link: /api/
    - theme: alt
      text: GitHub
      link: https://github.com/Xenossolitarius/mariner

features:
  - title: Fits the Page You Have
    details: One tag in any HTML, a script, your Node server, a Laravel, Rails or Django backend, or Mariner in front of your site. Pick a way and change it later.
    link: /getting-started/ways-to-use
    linkText: Ways to use Mariner
  - title: Framework Agnostic
    details: Vue, React, Preact, Svelte, Solid, Lit or plain JavaScript, side by side on one page. If it builds with Vite, it works with Mariner.
  - title: Server Rendering (Experimental)
    details: The apps' HTML is on the page before their code loads, and the browser takes over from there. With Next.js, Nuxt, Express, and packages for eight other backends.
    link: /guide/server-rendering
    linkText: Server rendering
  - title: Dependency Isolation
    details: Each microfrontend gets its own Vite dev server. Different apps can use different versions of the same dependency.
  - title: Cargo - Server-Side Data
    details: Inject server-side data into your microfrontends with useCargo(). Fetch from APIs, databases, or environment variables.
  - title: Fleet Mode
    details: Group microfrontends into fleets with shared or isolated Vite servers. Scale from 2 apps to 1000+.
  - title: Lighthouse - Shared State
    details: One page-wide store and event hub for every app and the host page, whatever the framework. Beacons with their owners and actions, shallow signals, typed and checked before a deploy.
  - title: Helm - Navigation Across Apps
    details: vue-router, React Router and plain route tables on one history, the page's. Back and forward across apps, links by name with typed params, checked before a deploy.
  - title: Type-Safe Cross-App Imports
    details: Import from other microfrontends with navigator:appname syntax. Full TypeScript support with generated type definitions.
---
