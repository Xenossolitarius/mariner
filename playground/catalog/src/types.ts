/** A product of the catalog (whole euros): its id is its URL (/catalog/compass) */
export type Product = { id: string; name: string; price: number; text: string }

/** AddToCart.vue's props, a type of another file: Vue's compiler reads it (with TypeScript 7 too, Mariner helping) */
export type AddToCartProps = { product: Product }

/** What the catalog's cargo (cargo.ts) gives */
export type CatalogCargo = { products: Product[] }
