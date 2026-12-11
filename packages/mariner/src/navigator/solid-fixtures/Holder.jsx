// A test app holding an island of `inner`, its `n` the island's props, and a counter of its own (a re-render)
import { createSignal } from 'solid-js'
import { MarinerIsland } from '../solid-island'

export default function Holder(props) {
  const [clicks, setClicks] = createSignal(0)
  return (
    <section>
      <button onClick={() => setClicks((value) => value + 1)}>clicks {clicks()}</button>
      <MarinerIsland
        name="inner"
        props={{ n: props.n ?? 1 }}
        fallback="Loading <inner>"
        id="inner-1"
        loading="eager"
        class="cart"
      />
    </section>
  )
}
