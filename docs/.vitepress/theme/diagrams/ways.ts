// The six ways an app gets onto a page: what each needs at the build, on your servers and in the browser, and where
// the app's first HTML is made

export type WayId = 1 | 2 | 3 | 4 | 5 | 6

/** A thing at one of the three stations; `makes`: the app's first HTML is made here */
export type Stop = { text: string; makes?: string }

export type Way = {
  title: string
  /** Its section on the Ways page */
  anchor: string
  pick: string
  build: Stop[]
  /** From the top; the last one answers the browser */
  server: Stop[]
  browser: Stop[]
}

const FILES: Stop = { text: 'The apps’ files' }
const TAKES_OVER: Stop = { text: 'The app takes over' }

export const WAYS: Record<WayId, Way> = {
  1: {
    title: 'An island tag',
    anchor: '_1-an-island-tag',
    pick: 'For any page. Start here if you are not sure.',
    build: [FILES],
    server: [{ text: 'A static host' }],
    browser: [{ text: '<mariner-island>', makes: 'The app starts in its tag' }],
  },
  2: {
    title: 'Mounted from JavaScript',
    anchor: '_2-mounted-from-javascript',
    pick: 'For a page that is a JavaScript app already.',
    build: [FILES],
    server: [{ text: 'A static host' }],
    browser: [{ text: 'Your script', makes: 'The app starts when you say' }],
  },
  3: {
    title: 'HTML from the build',
    anchor: '_3-html-from-the-build',
    pick: 'For content that is the same for every visitor.',
    build: [{ text: 'sail build', makes: 'Writes the app’s HTML' }],
    server: [{ text: 'A static host' }],
    browser: [TAKES_OVER],
  },
  4: {
    title: 'Your Node server renders',
    anchor: '_4-your-node-server-renders',
    pick: 'For Next.js, Nuxt, Express or a Node server of yours.',
    build: [FILES],
    server: [{ text: 'Your server', makes: 'Mariner renders inside it' }],
    browser: [TAKES_OVER],
  },
  5: {
    title: 'Your backend calls Mariner',
    anchor: '_5-your-backend-calls-mariner',
    pick: 'For Laravel, Rails, Django, Spring and other backends.',
    build: [FILES],
    server: [{ text: 'Mariner', makes: 'Renders when asked' }, { text: 'Your backend' }],
    browser: [TAKES_OVER],
  },
  6: {
    title: 'Mariner in front of your site',
    anchor: '_6-mariner-in-front-of-your-site',
    pick: 'For a site you would rather not add a package to.',
    build: [FILES],
    server: [{ text: 'Your site' }, { text: 'Mariner', makes: 'Renders pages passing by' }],
    browser: [TAKES_OVER],
  },
}
