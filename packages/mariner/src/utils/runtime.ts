// What runs this process. Bun and Deno both say they are Node in `process.versions.node` (the Node they stand in for);
// their own globals tell them apart. No imports: the proxy and the Nitro runtime read it too

export const onBun = () => 'Bun' in globalThis
export const onDeno = () => 'Deno' in globalThis

/** Node itself, whose `navigator.userAgent` is `Node.js/{major}`: not Bun, Deno or Workers */
export const onNode = () => {
  const agent = (globalThis as { navigator?: { userAgent?: unknown } }).navigator?.userAgent
  return typeof agent === 'string' && agent.startsWith('Node.js/')
}

/** The runtime and its version, for a message: `Node 24.11.0`, `Bun 1.4.5` */
export const runtimeName = (versions: Record<string, string | undefined> = process.versions) =>
  versions.bun ? `Bun ${versions.bun}` : versions.deno ? `Deno ${versions.deno}` : `Node ${versions.node}`
