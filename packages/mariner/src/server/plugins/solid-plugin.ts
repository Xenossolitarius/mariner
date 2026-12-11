import type { PluginOption } from 'vite'

/**
 * Whether a build's plugins may hold `@solidjs/vite-plugin`'s main one, `solid` (`solid-lazy-chunks.ts`, a chunk of its
 * own, is loaded only then): nested arrays followed; a promise may be anything
 */
export const mayHoldSolid = (option: PluginOption): boolean =>
  Array.isArray(option)
    ? option.some(mayHoldSolid)
    : option instanceof Promise ||
      (!!option && typeof option === 'object' && 'name' in option && option.name === 'solid')
