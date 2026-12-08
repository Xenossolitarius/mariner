import { useCargo } from 'mariner-fe/navigator'
import type { CatalogCargo, Product } from './types'

/**
 * What the catalog sells: its cargo (cargo.ts), in the code since the build ran it (`sail dev` runs it per page
 * load). Module code: every mount of the catalog sees the same list. None when the cargo failed (dev reports it)
 */
export const PRODUCTS: readonly Product[] = useCargo<CatalogCargo | null>()?.products ?? []

/** The product of a URL's id, if the catalog has it */
export const productById = (id: unknown) => PRODUCTS.find((product) => product.id === id)

/** A price as the shop shows it: whole euros */
export const euros = (amount: number) => `€${amount}`
