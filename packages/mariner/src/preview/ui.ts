// What the preview panel and the dev overlay render with: each bundles its own copy (browser modules with
// no imports)
import type { PanelCargo } from './shared'

/** An error's message, or the value as text */
export const describeError = (error: unknown) => (error instanceof Error ? error.message : String(error))

/** `document.createElement` with attributes, text and children */
export const element = <K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  attributes: Record<string, string> = {},
  ...children: (Node | string)[]
): HTMLElementTagNameMap[K] => {
  const node = doc.createElement(tag)
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value)
  node.append(...children)
  return node
}

/**
 * The page's CSP nonce, for the `<style>` a panel adds: `<meta property="csp-nonce">` (Vite's convention),
 * else `window.__MARINER__.nonce` (set by the page), else the `<script>` that loaded `own` (the module's own
 * URL), else the first script with one. The `nonce` property first: a browser hides the attribute
 */
export const pageNonce = (doc: Document, own?: string) => {
  const meta = doc.querySelector<HTMLMetaElement>('meta[property="csp-nonce"]')
  const page = (doc.defaultView as (Window & { __MARINER__?: { nonce?: string } }) | null)?.__MARINER__
  const script = own === undefined ? undefined : [...doc.scripts].find((one) => one.src === own)
  return (
    meta?.nonce ||
    meta?.getAttribute('nonce') ||
    meta?.content ||
    page?.nonce ||
    script?.nonce ||
    doc.querySelector<HTMLScriptElement>('script[nonce]')?.nonce ||
    ''
  )
}

/**
 * The phases the adapters and the island measure (`mariner:{app}:{phase}`), in the order an app goes through them
 * (`hydrate` in place of `mount` for server HTML)
 */
export const MEASURED_PHASES = ['import', 'hydrate', 'mount', 'update', 'unmount'] as const

/** A measure's duration as the panels show it: milliseconds, one decimal */
export const roundMs = (ms: number) => Math.round(ms * 10) / 10

/** What an app's cargo is, as `{preview}/@cargo/{app}` answers it */
export const cargoText = (cargo: PanelCargo) => {
  if (cargo.cargo === false) return 'No cargo'
  if (cargo.cargo === 'build') return 'In navigator.js since the build (cargo mode build)'
  if (cargo.cargo === 'page') return 'From the page (cargo mode page): a render call gives it, or the backend embeds it'
  const where =
    cargo.mode === 'inline'
      ? 'Inline in navigator.js, per request. '
      : cargo.mode === 'page'
        ? 'From the page (cargo mode page); else cargo.ts, sample data in sail dev. '
        : cargo.mode
          ? 'From cargo-data.js, per request. '
          : ''
  if (!cargo.run) return `${where}Not run yet`
  const time = new Date(cargo.run.at).toLocaleTimeString()
  return `${where}${cargo.run.error ? `Failed at ${time}: ${cargo.run.error}` : `Ran at ${time} in ${cargo.run.ms} ms`}`
}

/** The cargo's data, as the panels show it: none before a run, or for a build's cargo (in its code) */
export const cargoData = (cargo: PanelCargo) =>
  cargo.cargo === true && cargo.run ? JSON.stringify(cargo.run.data, null, 2) : ''
