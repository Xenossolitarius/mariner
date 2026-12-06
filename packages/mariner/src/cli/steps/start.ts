import { TAGLINE } from '../messages'
import { isInteractive, renderBox, style, terminalColumns } from '../ui'
import { fullLogo } from '../utils/logo'

/** The logo without its blank margins, every line as wide as the widest */
const logoLines = (() => {
  const lines = fullLogo.split('\n').map((line) => line.trimEnd())
  const indent = Math.min(...lines.filter(Boolean).map((line) => line.length - line.trimStart().length))
  const trimmed = lines.map((line) => line.slice(indent))
  const width = Math.max(...trimmed.map((line) => line.length))
  return trimmed.map((line) => line.padEnd(width))
})()

/** The banner in a clack box: the logo when the terminal is wide enough for it, and the tagline */
export const startMessage = (columns = terminalColumns()) => {
  const logo =
    logoLines[0].length + 8 <= columns ? `${logoLines.map((line) => style('bold', line)).join('\n')}\n\n` : ''
  return renderBox(`${logo}${style(['cyan', 'bold'], TAGLINE)}`, '', {
    contentAlign: 'center',
    contentPadding: 2,
    formatBorder: (text) => style(['cyan', 'dim'], text),
  })
}

let shown = false

/** Prints the Mariner banner, once per run and only in an interactive terminal (logs stay free of it) */
export const start = () => {
  if (shown || !isInteractive()) return
  shown = true
  console.log(startMessage())
}
