/** One item of the catalog (whole euros) */
export type Item = { id: string; name: string; price: number; text: string }

/** What the catalog sells: the ids are its URLs (/catalog/compass) */
export const ITEMS: readonly Item[] = [
  { id: 'compass', name: 'Compass', price: 24, text: 'Brass, liquid-filled, true in any weather.' },
  { id: 'spyglass', name: 'Spyglass', price: 58, text: 'Three brass draws: see the next port before it sees you.' },
  { id: 'lantern', name: 'Lantern', price: 17, text: 'Storm-proof, with a week of oil.' },
]
