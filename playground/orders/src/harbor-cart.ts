import type { ValueOf } from 'mariner-fe/lighthouse'

/**
 * Harbor's cart as the catalog declares it (`MarinerState['harbor:cart']`, from .mariner/mariner.d.ts): the catalog
 * defines and owns the beacon, so orders reads it and changes it only through its actions (`add`, `remove`,
 * `clear`): a `set` from orders would be refused
 */
export type CartLines = ValueOf<MarinerState['harbor:cart']>

const NONE: CartLines = []

/** The lines (none before the beacon has a value: a page whose map does not note its `initial`) */
export const linesOf = (lines: CartLines | undefined) => lines ?? NONE

/** How many items the cart holds */
export const countOf = (lines: CartLines | undefined) => linesOf(lines).reduce((count, line) => count + line.qty, 0)

/** What the cart's lines cost (whole euros) */
export const subtotalOf = (lines: CartLines) => lines.reduce((sum, line) => sum + line.price * line.qty, 0)
