// A Unix socket's file mode as `--socket-mode` takes it, and its buffers' size as `--socket-buffer` and
// `MARINER_RENDER_SOCKET_BUFFER` take it: import-free, so the render calls over HTTP (`render/http-renderer.ts`, edge
// runtimes too) read the size without the server's socket code (`socket.ts`, `socket-buffer.ts`)

/** The socket file's mode by default: the owner and the group read and write, nobody else (`--socket-mode`) */
export const DEFAULT_SOCKET_MODE = 0o660

/** `--socket-mode` (and `SAIL_SOCKET_MODE`): octal, as chmod takes it (`660`, `0660`, `0o600`), at most `777` */
export const parseSocketMode = (value: string) => {
  const match = /^(?:0o?)?([0-7]{1,4})$/i.exec(value.trim())
  const mode = match ? Number.parseInt(match[1]!, 8) : Number.NaN
  return Number.isInteger(mode) && mode <= 0o777 ? mode : undefined
}

/** A mode as chmod writes it: `660` */
export const modeText = (mode: number) => mode.toString(8).padStart(3, '0')

/** The size Mariner raises a Unix socket's buffers to by default, in bytes: 128 KiB, TCP's on macOS */
export const SOCKET_BUFFER = 128 * 1024

/** The largest size `setsockopt` takes (a C `int`) */
export const MAX_SOCKET_BUFFER = 0x7fff_ffff

const UNITS: Record<string, number> = { '': 1, k: 1024, m: 1024 ** 2, g: 1024 ** 3 }

/**
 * `--socket-buffer` (`SAIL_SOCKET_BUFFER`) and `MARINER_RENDER_SOCKET_BUFFER`: `off` (also `none`, `false`, `no`, `0`;
 * any case) → `false`, the system's buffers; a size in bytes, or with `k`, `m` or `g` (binary: `256k`, `1m`,
 * `kb`/`kib` alike), from 1024 to 2 GiB − 1 (a C `int`); anything else undefined
 */
export const parseSocketBuffer = (value: string): number | false | undefined => {
  const text = value.trim().toLowerCase()
  if (/^(off|none|false|no|0)$/.test(text)) return false
  const match = /^(\d+(?:\.\d+)?)\s*([kmg]?)(?:i?b)?$/.exec(text)
  const bytes = match ? Math.floor(Number(match[1]) * UNITS[match[2]!]!) : Number.NaN
  return bytes >= 1024 && bytes <= MAX_SOCKET_BUFFER ? bytes : undefined
}
