// module.d.ts
declare module 'virtual:*' {
  // eslint-disable-next-line
  export const emitter: any
}

// js-test is a plain JS navigator, so generate-types emits no types for it
declare module 'navigator:js-test'
