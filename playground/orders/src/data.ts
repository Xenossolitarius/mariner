/** An order: what was in it (catalog item ids) and where it is */
export type Order = { id: string; items: { id: string; name: string }[]; status: string }

const ORDERS: readonly Order[] = [
  {
    id: '1',
    items: [
      { id: 'compass', name: 'Compass' },
      { id: 'lantern', name: 'Lantern' },
    ],
    status: 'Delivered',
  },
  { id: '2', items: [{ id: 'spyglass', name: 'Spyglass' }], status: 'At sea' },
]

/** The orders, for the list */
export const orderIds = ORDERS.map((order) => order.id)

/** React Router's loader for an order: as from a server, a moment later; null for an id there is no order of */
export const loadOrder = async (id: string | undefined): Promise<Order | null> => {
  await new Promise((done) => setTimeout(done, 100))
  return ORDERS.find((order) => order.id === id) ?? null
}
