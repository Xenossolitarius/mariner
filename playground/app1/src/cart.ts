// The cart every app on the page shares through Lighthouse (`mariner-fe/lighthouse`), whatever its framework.
// app1 defines it and owns it: only app1 (and the host page) may set it; every app changes it through its actions
// (`add`, `clear`), which run app1's code. Module code: it runs once per page, however many times app1 is mounted
import { defineBeacon } from 'mariner-fe/lighthouse'

/** One item of the cart (whole euros: the demo has no rounding to do) */
export type CartItem = { id: string; name: string; price: number }

/** What app1 sells */
export const PRODUCTS: readonly CartItem[] = [
  { id: 'compass', name: 'Compass', price: 24 },
  { id: 'spyglass', name: 'Spyglass', price: 58 },
  { id: 'lantern', name: 'Lantern', price: 17 },
]

/**
 * The cart: empty until something is added, kept for the tab (a reload keeps it) and shared with the page's other
 * tabs. Its `initial` is a literal, so the import maps carry it: another app reads `[]` before app1 has loaded
 */
export const cart = defineBeacon('cart', {
  initial: [] as CartItem[],
  owner: ['app1'],
  persist: 'session',
  sync: true,
  actions: {
    /** Adds the item: a new array, as beacons are shallow (never push into the array the beacon holds) */
    add: (items, item: CartItem) => [...items, item],
    /** Empties the cart */
    clear: (): CartItem[] => [],
  },
})

// The beacon (its value and actions) and the event, typed for every app: type generation carries this block to
// .mariner/mariner.d.ts
declare global {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- augments Lighthouse's global interface
  interface MarinerState {
    /** What the shopper added, in order: app1 defines it */
    cart: typeof cart
  }
  // oxlint-disable-next-line typescript/consistent-type-definitions -- augments Lighthouse's global interface
  interface MarinerEvents {
    /** app1 added an item to the cart */
    'cart:add': CartItem
  }
}
