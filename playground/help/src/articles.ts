/** A help article */
export type Article = { title: string; text: string }

const ARTICLES: Readonly<Record<string, Article>> = {
  shipping: { title: 'Shipping', text: 'Every order leaves port within two days, by the fastest ship in the harbour.' },
  returns: { title: 'Returns', text: 'Not what you hoped for? Send it back within thirty days, no questions asked.' },
  care: { title: 'Care', text: 'Wipe brass with a dry cloth; keep salt water away from the lenses.' },
}

/** The topics, for the index */
export const TOPICS = Object.entries(ARTICLES).map(([id, { title }]) => ({ id, title }))

/**
 * The loader of the topic route: as from a server, a moment later (the navigation's `signal` aborts it when a newer
 * one starts); null for a topic there is no article on
 */
export const loadArticle = (topic: string, signal: AbortSignal) =>
  new Promise<Article | null>((done, fail) => {
    const timer = setTimeout(() => done(ARTICLES[topic] ?? null), 150)
    signal.addEventListener('abort', () => {
      clearTimeout(timer)
      fail(signal.reason)
    })
  })
