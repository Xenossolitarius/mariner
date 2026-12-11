// A test component of the Lighthouse bindings: the beacon `key` (`select`ed), each value it shows noted in `seen`, its
// `inc` action on click; with `event`, the event's payloads and meta noted in `heard`
import { untrack } from 'solid-js'
import { lighthouse } from 'mariner-fe/lighthouse'
import { useLighthouse, useLighthouseEvent } from '../solid'

export default function Reader(props) {
  // Read once, as it starts
  const { key, select, seen = [], event, heard = [] } = untrack(() => ({ ...props }))
  const value = useLighthouse(key, select)
  if (event) useLighthouseEvent(event, (payload, meta) => heard.push([payload, meta.app]))

  const shown = () => {
    seen.push(value())
    return String(value())
  }
  return <button onClick={() => lighthouse(key).inc()}>{shown()}</button>
}
