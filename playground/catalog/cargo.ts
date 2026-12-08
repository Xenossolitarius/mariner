import type { CatalogCargo } from './src/types'

// The catalog's stock, as a server would give it. Its cargo mode is `build` (mariner.config.ts): `sail build` runs
// this once and puts the data in the code, `sail dev` runs it on every page load. The ids are the products' URLs
// (/catalog/compass); compass, spyglass and lantern are the ones the tests and the orders app know
export const cargo = async (): Promise<CatalogCargo> => ({
  products: [
    { id: 'compass', name: 'Compass', price: 24, text: 'Brass, liquid-filled, true in any weather.' },
    { id: 'spyglass', name: 'Spyglass', price: 58, text: 'Three brass draws: see the next port before it sees you.' },
    { id: 'lantern', name: 'Lantern', price: 17, text: 'Storm-proof, with a week of oil.' },
    { id: 'sextant', name: 'Sextant', price: 96, text: 'The sun, the horizon and a steady hand: noon to the mile.' },
    { id: 'bell', name: "Ship's bell", price: 42, text: 'Cast bronze, heard through the thickest fog.' },
    { id: 'chart', name: 'Sea chart', price: 12, text: 'The coast to the next lighthouse, on spray-proof paper.' },
  ],
})
