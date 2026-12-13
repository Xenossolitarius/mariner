// The three apps in every picture of the docs, as in Harbor, the live demo: each keeps its color and its framework

export type AppName = 'header' | 'catalog' | 'orders' | 'help'

export const FRAMEWORKS: Record<AppName, string> = {
  header: 'JavaScript',
  catalog: 'Vue',
  orders: 'React',
  help: 'Svelte',
}

/**
 * What a visitor sees where an app goes: nothing yet (the page has not arrived that far), what the page holds until
 * the app loads, the app's HTML from a server or the build, the running app, or one that failed
 */
export type TileState = 'none' | 'fallback' | 'html' | 'live' | 'failed'
