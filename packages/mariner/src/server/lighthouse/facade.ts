import {
  LIGHTHOUSE_EXPORTS,
  LIGHTHOUSE_INTERNAL,
  LIGHTHOUSE_PASSED,
  LIGHTHOUSE_SPECIFIER,
} from '../../lighthouse/exports'

/**
 * An app's own import of `mariner-fe/lighthouse` resolves to `\0mariner-lighthouse:{app}`: the page's core (the
 * shared URL) with what the app does attributed to it. Imports from dependencies' code (the bindings) take the
 * shared URL itself: they attribute through the adapter's mount
 */
export const LIGHTHOUSE_FACADE_PREFIX = '\0mariner-lighthouse:'

/** The facade's module id for an app */
export const lighthouseFacadeId = (app: string) => `${LIGHTHOUSE_FACADE_PREFIX}${app}`

/** The app a facade id is for (null: not a facade) */
export const facadeApp = (id: string) =>
  id.startsWith(LIGHTHOUSE_FACADE_PREFIX) ? id.slice(LIGHTHOUSE_FACADE_PREFIX.length) : null

/**
 * The facade's code: the exports of `LIGHTHOUSE_PASSED` (`forApp`, `serverValue`) as the core has them, every other
 * one but the internal ones (`createRuntime`) bound to `forApp(app)` on its first call (the core installs the page's
 * runtime on a call, never on import). Each binding is pure: what the app does not use is tree-shaken. `source` (a
 * server module, `serverModulePlugin`): the app's calls name the module they come from (`forApp(app, { source:
 * import.meta.url })`: the server module's URL, one file), so a server's runtime keeps its definitions apart from
 * another release's of the app
 */
export const lighthouseFacade = (app: string, url: string, { source = false }: { source?: boolean } = {}) => {
  const target = JSON.stringify(url)
  const options = source ? ', { source: import.meta.url }' : ''
  return [
    `// ${LIGHTHOUSE_SPECIFIER} for ${app}: the page's Lighthouse, attributed to the app`,
    `import { forApp } from ${target}`,
    `export { ${LIGHTHOUSE_PASSED.join(', ')} } from ${target}`,
    'let api',
    'const bound = (name) => function () {',
    `  const own = api || (api = forApp(${JSON.stringify(app)}${options}))`,
    '  return own[name].apply(own, arguments)',
    '}',
    ...LIGHTHOUSE_EXPORTS.filter(
      (name) => !LIGHTHOUSE_PASSED.includes(name) && !LIGHTHOUSE_INTERNAL.includes(name),
    ).map((name) => `export const ${name} = /* @__PURE__ */ bound(${JSON.stringify(name)})`),
    '',
  ].join('\n')
}
