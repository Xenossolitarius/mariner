import { emitKeypressEvents } from 'node:readline'
import { isInteractive } from '../ui'

/** A key of the dev console and what it does */
export type Shortcut = { key: string; action: () => unknown }

/** stdin, or a stand-in for it in tests */
export type KeyInput = NodeJS.ReadableStream & { isTTY?: boolean; setRawMode?: (mode: boolean) => unknown }

/** What readline says about a keypress */
type Key = { name?: string; ctrl?: boolean; meta?: boolean }

export type BindOptions = {
  input?: KeyInput
  /** Keys are read only in an interactive terminal: never in CI, from a pipe or with `TERM=dumb` */
  interactive?: boolean
  /** Ctrl+C (and Ctrl+D): in raw mode the terminal sends them as keys instead of a signal */
  onInterrupt: () => void
  /** An action that threw or rejected */
  onError: (error: unknown) => void
}

/**
 * Reads single keypresses from the terminal (raw mode: no Enter needed, nothing echoed) and runs the
 * shortcut of each key, case-insensitively; other keys are ignored. Ctrl+C runs `onInterrupt`, the way
 * the process exits on SIGINT outside raw mode. Does nothing unless the terminal is interactive, so
 * piped and CI runs never wait on stdin. Returns the function that unbinds the keys and restores the
 * terminal (cooked mode, stdin paused).
 */
export const bindShortcuts = (
  shortcuts: Shortcut[],
  { input = process.stdin as KeyInput, interactive = isInteractive(), onInterrupt, onError }: BindOptions,
): (() => void) => {
  if (!interactive || !input.isTTY || typeof input.setRawMode !== 'function') return () => {}

  emitKeypressEvents(input)
  input.setRawMode(true)
  input.resume()

  const onKeypress = (text: string | undefined, key: Key = {}) => {
    if (key.ctrl && (key.name === 'c' || key.name === 'd')) return onInterrupt()
    if (key.ctrl || key.meta) return
    const name = (key.name ?? text ?? '').toLowerCase()
    const shortcut = shortcuts.find((candidate) => candidate.key === name)
    if (!shortcut) return
    try {
      const result = shortcut.action()
      if (result instanceof Promise) result.catch(onError)
    } catch (error) {
      onError(error)
    }
  }
  input.on('keypress', onKeypress)

  let bound = true
  return () => {
    if (!bound) return
    bound = false
    input.off('keypress', onKeypress)
    input.setRawMode?.(false)
    input.pause()
  }
}
