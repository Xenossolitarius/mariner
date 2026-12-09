import type { Conditions as Weather } from './types'
import './conditions.css'

/** The instruments' readings: loaded lazily by the log (its own chunk in the browser, inlined in the server module) */
export default function Conditions({ conditions }: { conditions: Weather }) {
  return (
    <dl className="conditions">
      <div>
        <dt>Wind</dt>
        <dd>{conditions.wind}</dd>
      </div>
      <div>
        <dt>Sea</dt>
        <dd>{conditions.sea}</dd>
      </div>
      <div>
        <dt>Visibility</dt>
        <dd>{conditions.visibility}</dd>
      </div>
      <div>
        <dt>Pressure</dt>
        <dd>{`${conditions.pressure} hPa`}</dd>
      </div>
    </dl>
  )
}
