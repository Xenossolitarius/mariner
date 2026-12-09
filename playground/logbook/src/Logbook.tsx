import { lazy, Suspense, useEffect, useId, useState, type FormEvent } from 'react'
import { useCargo } from 'mariner-fe/navigator'
import { utcTime, type Entry, type LogbookCargo } from './types'
import './logbook.css'

// Code-split: the server build inlines it and the server's render waits for it; in the browser its chunk loads while
// the rest hydrates, and React hydrates this boundary once it arrives. Its CSS is a module of its own
const Conditions = lazy(() => import('./Conditions'))

export function Logbook({ title = "Ship's log" }: { title?: string }) {
  // The page view's cargo, in a component: on the server the render's (runRender), in the browser the page's
  // embedded copy
  const cargo = useCargo<LogbookCargo | null>()
  const [entries, setEntries] = useState<Entry[]>(() => cargo?.entries ?? [])
  // Set once React committed in the browser (hydrated or mounted): the server's HTML and the hydration both say static
  const [live, setLive] = useState(false)
  useEffect(() => setLive(true), [])
  // The same id on the server and in the browser (the navigator's identifierPrefix on both)
  const field = useId()

  const add = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const form = event.currentTarget
    const value = new FormData(form).get('entry')
    const text = typeof value === 'string' ? value.trim() : ''
    if (!text) return
    const at = Date.now()
    setEntries((list) => [{ id: `local-${at}`, time: utcTime(at), text, position: 'Position by GPS' }, ...list])
    form.reset()
  }

  return (
    <article className="logbook" data-live={live}>
      <header className="logbook-head">
        <svg className="logbook-mark" width="44" height="44" viewBox="0 0 44 44" aria-hidden="true">
          <rect width="44" height="44" rx="12" fill="#0b2a3c" />
          <path d="M13 12h14a4 4 0 0 1 4 4v16H17a4 4 0 0 1-4-4z" fill="#f6efe3" />
          <path d="M17 18h10M17 22h10M17 26h6" stroke="#1f6f8b" strokeWidth="2" strokeLinecap="round" />
          <path d="M13 28a4 4 0 0 0 4 4" fill="none" stroke="#c9a24d" strokeWidth="2" />
        </svg>
        <div className="logbook-title">
          <p className="logbook-eyebrow">{cargo ? `${cargo.vessel} · ${entries.length} entries` : 'No cargo'}</p>
          <h2>{title}</h2>
        </div>
        <span className="logbook-status" data-testid="logbook-status">
          {live ? 'Interactive' : 'Static HTML'}
        </span>
      </header>

      {cargo ? (
        <>
          <Suspense fallback={<p className="logbook-loading">Reading the instruments…</p>}>
            <Conditions conditions={cargo.conditions} />
          </Suspense>

          <form className="logbook-form" onSubmit={add}>
            <label htmlFor={field}>New entry</label>
            <div className="logbook-row">
              <input id={field} name="entry" placeholder="Wind backing west, reefed the main" autoComplete="off" />
              <button type="submit">Log it</button>
            </div>
          </form>

          <ol className="logbook-entries">
            {entries.map((entry) => (
              <li key={entry.id}>
                <time>{entry.time}</time>
                <p>{entry.text}</p>
                <span>{entry.position}</span>
              </li>
            ))}
          </ol>

          <footer className="logbook-foot">
            <span>{`Issued ${utcTime(cargo.issued)} · cargo run ${cargo.run}`}</span>
            <span>Entries you add stay in this page</span>
          </footer>
        </>
      ) : (
        <p className="logbook-empty">No log: the cargo did not run.</p>
      )}
    </article>
  )
}
