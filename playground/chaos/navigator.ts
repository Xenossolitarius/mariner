import { createReactNavigator } from 'mariner-fe/navigator/react'
import { Chaos } from './src/Chaos'

// The adapter renders Chaos inside its error boundary: when Chaos throws while rendering (after its first render),
// the boundary catches it, dispatches `mariner:error` (phase `render`) on the target, unmounts the root and puts back
// what the target held before (an island's fallback); `<mariner-island>` relays it as `mariner-island:error`. The
// page goes on. `name`: what its errors and measures are attributed to
export const navigator = createReactNavigator(Chaos, { name: 'chaos' })
