/** The frameworks, languages and fleet modes `sail create` takes: its flags' choices (no imports: the command registers them at startup) */
export const FRAMEWORKS = ['vue', 'react', 'vanilla'] as const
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
  vanilla: [],
}
