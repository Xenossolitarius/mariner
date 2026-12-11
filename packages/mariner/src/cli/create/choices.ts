/** The frameworks, languages and fleet modes `sail create` takes: its flags' choices (no imports: the command registers them at startup) */
export const FRAMEWORKS = ['vue', 'react', 'preact', 'svelte', 'solid', 'lit', 'vanilla'] as const
export type Framework = (typeof FRAMEWORKS)[number]

export const LANGUAGES = ['ts', 'js'] as const
export type Language = (typeof LANGUAGES)[number]

export const FLEET_MODES = ['isolated', 'shared'] as const

/** The packages offered to share, per framework (their own runtime; the rest is bundled as usual) */
export const SHARED_OFFERS: Record<Framework, { value: string; hint: string }[]> = {
  vue: [
    { value: 'vue', hint: 'one Vue for every app that shares it' },
    { value: 'pinia', hint: 'one Pinia for every app that shares it' },
  ],
  react: [
    { value: 'react', hint: 'one React for every app that shares it' },
    { value: 'react-dom', hint: 'share it with react' },
  ],
  preact: [{ value: 'preact', hint: 'one Preact for every app that shares it' }],
  // Svelte's compiled components import its internal modules: bundled, one copy per app
  svelte: [],
  // Solid's compiled templates import @solidjs/web's internals, and one Solid is one reactive graph for every app
  // sharing it (an error no boundary took halts it): bundled, one copy per app
  solid: [],
  // Lit defines its elements in the page's one custom element registry: an element of a shared Lit and one of an
  // app's own copy cannot share a tag, and its hydration support patches the copy the app imports: bundled
  lit: [],
  vanilla: [],
}
