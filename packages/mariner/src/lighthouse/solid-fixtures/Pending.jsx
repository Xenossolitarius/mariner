// A test component of the Lighthouse bindings: whether a task of the beacon `key` runs, each value it shows noted in
// `seen`
import { untrack } from 'solid-js'
import { useLighthousePending } from '../solid'

export default function Pending(props) {
  // Read once, as it starts
  const { key, seen = [] } = untrack(() => ({ ...props }))
  const busy = useLighthousePending(key)

  const shown = () => {
    seen.push(busy())
    return busy() ? 'busy' : 'idle'
  }
  return <p>{shown()}</p>
}
