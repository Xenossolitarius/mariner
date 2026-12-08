import { useId, useState } from 'react'
import './chaos.css'

/** What a host page gives chaos: the card's title */
export type ChaosProps = { title?: string }

/**
 * "Rough seas": a counter, and a button that makes this component throw while rendering. Nothing here catches it:
 * the adapter's error boundary does (`createReactNavigator`), and the rest of the page keeps working
 */
export function Chaos({ title = 'Rough seas' }: ChaosProps) {
  const [waves, setWaves] = useState(0)
  const [broken, setBroken] = useState(false)
  const heading = useId()

  // The next render throws: React gives up on this tree, and the adapter reports it (phase `render`)
  if (broken) throw new Error(`A rogue wave capsized chaos after ${waves} ${waves === 1 ? 'wave' : 'waves'}`)

  return (
    <section className="chaos" aria-labelledby={heading}>
      <h2 id={heading}>{title}</h2>
      <p className="chaos-text">
        A React app that fails on purpose. Break it: React's error boundary in Mariner's adapter catches the throw, the
        island reports it, and the shop around it sails on.
      </p>
      <p className="chaos-count" data-testid="waves">
        Waves ridden: <output>{waves}</output>
      </p>
      <div className="chaos-actions">
        <button type="button" className="chaos-button" onClick={() => setWaves((count) => count + 1)}>
          Ride a wave
        </button>
        <button type="button" className="chaos-button chaos-danger" onClick={() => setBroken(true)}>
          Break me
        </button>
      </div>
    </section>
  )
}
