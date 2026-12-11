import { useCargo } from 'mariner-fe/navigator'
import type { CatalogCargo, Product } from './types'

/**
 * What the catalog sells: its cargo (cargo.ts), in the code since the build ran it (`sail dev` runs it per page
 * load). None when the cargo failed (dev reports it). Read when a component asks, never at module scope: on the server
 * (`pnpm client:harbor:ssr`) the cargo belongs to the page view being rendered, and `sail dev` loads the module before
 * any page view (a top-level read there is `null`; the build's `ssr-cargo` warning)
 */
export const products = (): readonly Product[] => useCargo<CatalogCargo | null>()?.products ?? []

/** The product of a URL's id, if the catalog has it */
export const productById = (id: unknown) => products().find((product) => product.id === id)

/** A price as the shop shows it: whole euros */
export const euros = (amount: number) => `€${amount}`
