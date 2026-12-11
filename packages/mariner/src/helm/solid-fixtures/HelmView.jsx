// A test component of the Helm bindings: `useHelm(source, select)` shown by `format`, each value it shows noted in
// `seen`; `guard`: a leave guard; `navigator`: given the app's `navigate`; `links`: a `HelmLink` each
import { untrack } from 'solid-js'
import { HelmLink, useHelm, useHelmNavigate, useLeaveGuard } from '../solid'

export default function HelmView(props) {
  // Read once, as it starts
  const {
    source,
    select,
    format = (value) => JSON.stringify(value) ?? '',
    seen = [],
    guard,
    navigator,
    links = [],
  } = untrack(() => ({ ...props }))
  const match = source && useHelm(source, select)
  if (guard) useLeaveGuard(guard)
  navigator?.(useHelmNavigate())

  const shown = () => {
    const value = match?.()
    seen.push(value)
    return format(value)
  }
  return (
    <>
      {source ? <p>{shown()}</p> : null}
      {links.map(({ text, ...link }) => (
        <HelmLink {...link}>{text}</HelmLink>
      ))}
    </>
  )
}
