// The cart every app on the page shares through Lighthouse (`mariner-fe/lighthouse`), whatever its framework.
// app1 owns it: only app1 (and the host page) may write it; other apps ask with an event ('cart:clear'). Module
// code: it runs once per page, however many times app1 is mounted
import { emit, lighthouse, on, persist, sync } from 'mariner-fe/lighthouse'

/** One item of the cart (whole euros: the demo has no rounding to do) */
export type CartItem = { id: string; name: string; price: number }

// The slice and the events, typed for every app: type generation carries this block to .mariner/mariner.d.ts
declare global {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- augments Lighthouse's global interface
  interface MarinerState {
    /** What the shopper added, in order: app1 owns it */
    cart: CartItem[]
  }
  // oxlint-disable-next-line typescript/consistent-type-definitions -- augments Lighthouse's global interface
  interface MarinerEvents {
    /** app1 added an item to the cart */
    'cart:add': CartItem
    /** Asks app1, the cart's owner, to empty it */
    'cart:clear': void
  }
}

/** What app1 sells */
export const PRODUCTS: readonly CartItem[] = [
  { id: 'compass', name: 'Compass', price: 24 },
  { id: 'spyglass', name: 'Spyglass', price: 58 },
  { id: 'lantern', name: 'Lantern', price: 17 },
]

/** The cart: empty until something is added, owned by app1 */
export const cart = lighthouse('cart', () => [], { owner: true })

// Kept for the tab (a reload keeps the cart) and shared with the page's other tabs
persist(cart, { storage: 'session' })
sync(cart)

// The owner pattern: another app asks, app1 writes
on('cart:clear', () => cart.set([]))

/** Adds the item: a new array, as slices are shallow (never push into the array the slice holds) */
export const addToCart = (item: CartItem) => {
  cart.update((items) => [...items, item])
  emit('cart:add', item)
}
