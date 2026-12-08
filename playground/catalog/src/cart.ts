// Harbor's cart, shared by every app on the page through Lighthouse (`mariner-fe/lighthouse`), whatever its
// framework. The catalog defines it and owns it: only the catalog (and the host page) may set it; every other app
// changes it through its actions (`add`, `remove`, `clear`), which run this code. Module code: it runs once per page,
// however many times the catalog is mounted. Its key is `harbor:cart`, not `cart`: app1 owns a beacon `cart`, and
// two apps defining one key with other owners is a page conflict (`sail check` fails on it)
import { defineBeacon, emit } from 'mariner-fe/lighthouse'

/** A line of the cart: a product and how many of it (whole euros) */
export type CartLine = { id: string; name: string; price: number; qty: number }

/** What goes into the cart, and what `harbor:cart:add` tells the page: the product's id, name and price */
export type CartProduct = Pick<CartLine, 'id' | 'name' | 'price'>

/**
 * The cart: empty until something is added, kept for the tab (a reload keeps it) and shared with the page's other
 * tabs. Its `initial` is a literal, so the import maps carry it: another app reads `[]` before the catalog loads.
 * Shallow, as every beacon: each action returns a new array (and new lines), never changes the one it got
 */
export const cart = defineBeacon('harbor:cart', {
  initial: [] as CartLine[],
  owner: 'catalog',
  persist: 'session',
  sync: true,
  actions: {
    /** One more of the product: a new line, or the line's `qty` up by one */
    add: (lines, product: CartProduct): CartLine[] =>
      lines.some((line) => line.id === product.id)
        ? lines.map((line) => (line.id === product.id ? { ...line, qty: line.qty + 1 } : line))
        : [...lines, { id: product.id, name: product.name, price: product.price, qty: 1 }],
    /** One less of the product: its line's `qty` down by one, the line gone at none */
    remove: (lines, id: string): CartLine[] =>
      lines.flatMap((line) => (line.id !== id ? [line] : line.qty > 1 ? [{ ...line, qty: line.qty - 1 }] : [])),
    /** Empties the cart (an order was placed) */
    clear: (): CartLine[] => [],
  },
})

/** Adds the product through the cart's action and tells the page (the header's toast) */
export const addToCart = ({ id, name, price }: CartProduct) => {
  cart.add({ id, name, price })
  emit('harbor:cart:add', { id, name, price })
}

// The beacon (its value and actions) and the event, typed for every app: type generation carries this block to
// .mariner/mariner.d.ts (navigator.ts exports `CartLine`, so its declarations reach this module)
declare global {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- augments Lighthouse's global interface
  interface MarinerState {
    /** Harbor's cart, line by line: the catalog defines and owns it, any app changes it through its actions */
    'harbor:cart': typeof cart
  }
  // oxlint-disable-next-line typescript/consistent-type-definitions -- augments Lighthouse's global interface
  interface MarinerEvents {
    /** The catalog added a product to the cart */
    'harbor:cart:add': CartProduct
  }
}
