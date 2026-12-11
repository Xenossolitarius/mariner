// A test app with a head (`useHead`'s title) and other HTML than Greeting's
import { useHead } from '@solidjs/web'

export default function Titled(props) {
  useHead({ tag: 'title', props: { children: props.title ?? 'Untitled' } })
  return <p>{props.title ?? 'Untitled'}</p>
}
