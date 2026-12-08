/// <reference types="vite/client" />

// The promo's build-time settings (.env, .env.v2): what `import.meta.env` holds of them
// oxlint-disable-next-line typescript/consistent-type-definitions -- augments Vite's interface
interface ImportMetaEnv {
  readonly MARINER_PROMO_VERSION?: string
  readonly MARINER_PROMO_TEXT?: string
  /** brass, sea or navy: one of Harbor's colours */
  readonly MARINER_PROMO_TONE?: string
}
