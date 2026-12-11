// A test app: its props, its own state, `createUniqueId()`, the mount from the context
import { createEffect, createSignal, createUniqueId, untrack, useContext } from 'solid-js'
import { AppContext } from '../solid-app'

export default function Greeting(props) {
  const id = createUniqueId()
  const mount = useContext(AppContext)
  const [count, setCount] = createSignal(0)
  // Read once, as it starts (`untrack`: Solid warns about a read outside a tracking scope)
  if (untrack(() => props.fail) === 'init') throw new Error('broken at init')
  createEffect(
    () => props.fail,
    (fail) => {
      if (fail === 'effect') throw new Error('broken in an effect')
    },
  )
  const explode = () => {
    throw new Error('broken in a render')
  }
  return (
    <section id={id} data-app={mount.app ?? ''}>
      <h1>{props.title ?? 'none'}</h1>
      <button onClick={() => setCount((value) => value + 1)}>{count()}</button>
      {props.fail === 'render' ? <p>{explode()}</p> : null}
    </section>
  )
}
