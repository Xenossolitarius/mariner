/** A product of the catalog (whole euros): its id is its URL (/catalog/compass) */
export type Product = { id: string; name: string; price: number; text: string }

/** What the catalog's cargo (cargo.ts) gives */
export type CatalogCargo = { products: Product[] }
