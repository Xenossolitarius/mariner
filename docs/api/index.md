# API Reference

Mariner exposes these package entry points:

| Entry         | Import                                                              | Contents                                                                       |
| ------------- | ------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| Main          | `import { ... } from 'mariner-fe'`                                  | Config helpers, setup functions, types                                         |
| Navigator     | `import { ... } from 'mariner-fe/navigator'`                        | The navigator contract's types, `defineNavigator`, `resolveTarget`, `useCargo` |
| Vue adapter   | `import { createVueNavigator } from 'mariner-fe/navigator/vue'`     | `createVueNavigator` (imports `vue`)                                           |
| React adapter | `import { createReactNavigator } from 'mariner-fe/navigator/react'` | `createReactNavigator` (imports `react`, `react-dom`)                          |
| Island        | `import 'mariner-fe/island'`                                        | Defines `<mariner-island>`; `setIslandBase`, `MarinerIslandElement`            |
| Plugins       | `import { ... } from 'mariner-fe/plugins'`                          | Vite plugins for build/dev                                                     |

## Pages

- [Config](/api/config) — `defineMarinerConfig`, `MarinerUserConfig`, project types
- [Navigator](/api/navigator) — the navigator contract (`Navigator`, `MountedNavigator`, `NavigatorProps`), `createVueNavigator`, `createReactNavigator`, `defineNavigator`, `resolveTarget`, `useCargo`, and `mariner-fe/island`
- [Plugins](/api/plugins) — Vite plugins for virtual module resolution, cargo, and asset transforms
- [Constants](/api/constants) — Framework constants (`FILES`, `NAVIGATOR_MODULE_PREFIX`, etc.)
- [CLI](/api/cli) — `sail dev`, `sail build`, `sail serve`, `sail generate`
