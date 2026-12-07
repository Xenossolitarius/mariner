// The reactive graph: signals, computeds and effects on alien-signals' push-pull algorithm
// (`alien-signals/system`: `link`, `propagate`, `checkDirty`, …), with the surface Lighthouse needs instead of the
// package's own (`alien-signals`' index, the reference this follows): its nodes carry the app they belong to (the
// inspector counts them), values compare with `Object.is`, and an effect's error stays in the effect. A
// computed's getter that throws keeps the error as its value and throws it to whoever reads it. Effects do not
// nest (no effect scopes, no child effects: an effect created in another one is independent), so an effect is
// never another node's dependency. Every piece of state is in the closure, so a runtime is one graph (the
// page's, installed once: see `index.ts`)
import { createReactiveSystem, type Link, type ReactiveNode } from 'alien-signals/system'

// alien-signals' `ReactiveFlags` (a `const enum` in its declarations)
const MUTABLE = 1
const WATCHING = 2
const RECURSED_CHECK = 4
const RECURSED = 8
const DIRTY = 16
const PENDING = 32

export const SIGNAL = 0
export const COMPUTED = 1
export const EFFECT = 2

type Base = ReactiveNode & { flags: number; app: string | null }

/** A value (a beacon's): `pending` is the last one set, `value` the one readers saw, made current when read */
export type SignalNode = Base & { kind: typeof SIGNAL; value: unknown; pending: unknown }

/** A computed: `failed` when its getter threw (`value` is the error then) */
export type ComputedNode = Base & { kind: typeof COMPUTED; value: unknown; failed: boolean; getter: () => unknown }

/** An effect, or a subscription (`info`: what a `mariner:error` of it says) */
export type EffectNode = Base & {
  kind: typeof EFFECT
  fn: () => unknown
  cleanup: (() => void) | undefined
  info: 'effect' | 'subscriber'
}

export type GraphNode = SignalNode | ComputedNode | EffectNode

/** Reports what an effect (or its cleanup) threw */
export type EffectError = (error: unknown, effect: EffectNode) => void

const node = <T extends object>(fields: T, flags: number) =>
  ({ deps: undefined, depsTail: undefined, subs: undefined, subsTail: undefined, flags, ...fields }) as T & Base

export const createGraph = (fail: EffectError) => {
  let cycle = 0
  let runDepth = 0
  let batchDepth = 0
  let notifyIndex = 0
  let queuedLength = 0
  let active: GraphNode | undefined
  const queued: (EffectNode | undefined)[] = []

  const { link, unlink, propagate, checkDirty, shallowPropagate } = createReactiveSystem({
    update: (dep) => {
      const target = dep as GraphNode
      return target.kind === COMPUTED ? updateComputed(target) : target.kind === SIGNAL && updateSignal(target)
    },
    // Queues the effect (an effect has no parent to run first)
    notify(sub) {
      queued[queuedLength++] = sub as EffectNode
      sub.flags &= ~WATCHING
    },
    // A computed nothing reads any more lets go of what it read (computed again when read)
    unwatched(dep) {
      if ((dep as GraphNode).kind === COMPUTED && dep.depsTail !== undefined) {
        dep.flags = MUTABLE | DIRTY
        disposeDeps(dep as GraphNode)
      }
    },
  })

  const swap = (sub: GraphNode | undefined) => {
    const previous = active
    active = sub
    return previous
  }

  const disposeDeps = (sub: GraphNode) => {
    let dep = sub.depsTail
    while (dep !== undefined) {
      const previous = dep.prevDep
      unlink(dep, sub)
      dep = previous
    }
  }

  /** Unlinks the dependencies the last run did not read again */
  const purgeDeps = (sub: GraphNode) => {
    let dep = sub.depsTail !== undefined ? sub.depsTail.nextDep : sub.deps
    while (dep !== undefined) dep = unlink(dep, sub)
  }

  const updateSignal = (signal: SignalNode) => {
    signal.flags = MUTABLE
    return !Object.is(signal.value, (signal.value = signal.pending))
  }

  const updateComputed = (computed: ComputedNode) => {
    computed.depsTail = undefined
    computed.flags = MUTABLE | RECURSED_CHECK
    const previous = swap(computed)
    const old = computed.value
    const failed = computed.failed
    try {
      ++cycle
      computed.value = computed.getter()
      computed.failed = false
    } catch (error) {
      computed.value = error
      computed.failed = true
    } finally {
      active = previous
      computed.flags &= ~RECURSED_CHECK
      purgeDeps(computed)
    }
    return failed !== computed.failed || !Object.is(old, computed.value)
  }

  const runCleanup = (effect: EffectNode) => {
    const cleanup = effect.cleanup
    effect.cleanup = undefined
    const previous = swap(undefined)
    try {
      cleanup?.()
    } catch (error) {
      fail(error, effect)
    } finally {
      active = previous
    }
  }

  const execute = (effect: EffectNode) => {
    try {
      ++runDepth
      const cleanup = effect.fn()
      if (typeof cleanup === 'function') effect.cleanup = cleanup as () => void
    } catch (error) {
      fail(error, effect)
    } finally {
      --runDepth
    }
  }

  const run = (effect: EffectNode) => {
    const flags = effect.flags
    if (flags & DIRTY || (flags & PENDING && checkDirty(effect.deps!, effect))) {
      if (effect.cleanup) {
        runCleanup(effect)
        // Its cleanup stopped it
        if (!effect.flags) return
      }
      effect.depsTail = undefined
      effect.flags = WATCHING | RECURSED_CHECK
      const previous = swap(effect)
      try {
        ++cycle
        execute(effect)
      } finally {
        active = previous
        effect.flags &= ~RECURSED_CHECK
        purgeDeps(effect)
      }
    } else if (effect.deps !== undefined) {
      effect.flags = WATCHING
    }
  }

  const flush = () => {
    try {
      while (notifyIndex < queuedLength) {
        const effect = queued[notifyIndex]!
        queued[notifyIndex++] = undefined
        run(effect)
      }
    } finally {
      // Only a bug of this file throws here: what is left runs with the next flush
      while (notifyIndex < queuedLength) {
        const effect = queued[notifyIndex]!
        queued[notifyIndex++] = undefined
        effect.flags |= WATCHING | RECURSED
      }
      notifyIndex = 0
      queuedLength = 0
    }
  }

  const stop = (effect: EffectNode) => {
    effect.flags = 0
    disposeDeps(effect)
    if (effect.cleanup) runCleanup(effect)
  }

  /** The signal's value, made current (its readers learn whether it changed) */
  const current = (signal: SignalNode) => {
    if (signal.flags & DIRTY && updateSignal(signal) && signal.subs !== undefined) shallowPropagate(signal.subs)
    return signal.value
  }

  return {
    signal: (value: unknown, app: string | null) =>
      node({ kind: SIGNAL as typeof SIGNAL, app, value, pending: value }, MUTABLE),

    /** Reads the signal; inside an effect or a computed, a dependency of it */
    read: (signal: SignalNode) => {
      const value = current(signal)
      if (active !== undefined) link(signal, active, cycle)
      return value
    },

    peek: current,

    /** Sets the signal; its effects run now (or at the end of the batch). False: the same value (`Object.is`) */
    write: (signal: SignalNode, value: unknown) => {
      if (Object.is(signal.pending, value)) return false
      signal.pending = value
      signal.flags = MUTABLE | DIRTY
      if (signal.subs !== undefined) {
        propagate(signal.subs, runDepth > 0)
        if (!batchDepth) flush()
      }
      return true
    },

    computed: (getter: () => unknown, app: string | null) =>
      node({ kind: COMPUTED as typeof COMPUTED, app, getter, value: undefined, failed: false }, 0),

    /** The computed's value, computed again when what it read changed (or never computed); throws its error */
    readComputed: (computed: ComputedNode, track: boolean) => {
      const flags = computed.flags
      if (
        !flags ||
        flags & DIRTY ||
        (flags & PENDING && (checkDirty(computed.deps!, computed) || ((computed.flags = flags & ~PENDING), false)))
      ) {
        if (updateComputed(computed) && computed.subs !== undefined) shallowPropagate(computed.subs)
      }
      if (track && active !== undefined) link(computed, active, cycle)
      if (computed.failed) throw computed.value
      return computed.value
    },

    /** Runs `fn` now and again after what it read changed; the function returned stops it */
    effect: (fn: () => unknown, app: string | null, info: EffectNode['info']) => {
      const effect = node(
        { kind: EFFECT as typeof EFFECT, app, fn, info, cleanup: undefined as (() => void) | undefined },
        WATCHING | RECURSED_CHECK,
      )
      const previous = swap(effect)
      try {
        execute(effect)
      } finally {
        active = previous
        effect.flags &= ~RECURSED_CHECK
      }
      return () => stop(effect)
    },

    batch: <T>(fn: () => T): T => {
      ++batchDepth
      try {
        return fn()
      } finally {
        if (!--batchDepth) flush()
      }
    },

    untracked: <T>(fn: () => T): T => {
      const previous = swap(undefined)
      try {
        return fn()
      } finally {
        active = previous
      }
    },
  }
}

export type Graph = ReturnType<typeof createGraph>

/** The nodes reading `dep` now (its `subs` list) */
export const subscribersOf = (dep: ReactiveNode) => {
  const subs: GraphNode[] = []
  for (let sub: Link | undefined = dep.subs; sub !== undefined; sub = sub.nextSub) subs.push(sub.sub as GraphNode)
  return subs
}
