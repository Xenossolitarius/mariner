/** A line of an order: what was in it (catalog product ids), how many and at what price when the shop knows */
export type OrderLine = { id: string; name: string; qty?: number; price?: number }

/** An order: its lines and where it is; one placed at checkout says who it ships to, where, and what it cost */
export type Order = {
  id: string
  items: OrderLine[]
  status: string
  shipTo?: { name: string; port: string; days: number }
  shipping?: number
  total?: number
}

/** A port the harbour ships to, and how long the voyage takes */
export type Port = { id: string; name: string; days: number }

/** What the checkout's loader gives: the ports, what shipping costs, and above what it is free */
export type Shipping = { ports: Port[]; cost: number; freeOver: number }

/** The orders every visitor has (the tests know them): 1 is delivered, 2 is at sea */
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

const SHIPPING: Shipping = {
  ports: [
    { id: 'lisbon', name: 'Lisbon', days: 3 },
    { id: 'plymouth', name: 'Plymouth', days: 4 },
    { id: 'valletta', name: 'Valletta', days: 5 },
    { id: 'bergen', name: 'Bergen', days: 6 },
  ],
  cost: 6,
  freeOver: 50,
}

/** Where the orders placed in this tab are kept, so an order's page finds its order after a reload */
const PLACED = 'harbor:orders'

const later = (ms: number) => new Promise((done) => setTimeout(done, ms))

/** What this tab keeps of its orders (null: none, or no storage: a server has no tab) */
const storedText = () => {
  try {
    return sessionStorage.getItem(PLACED)
  } catch {
    return null
  }
}

/** The orders placed in this tab, oldest first (none when storage is off) */
const placed = (text = storedText()): Order[] => {
  try {
    const stored: unknown = JSON.parse(text ?? '[]')
    return Array.isArray(stored) ? (stored as Order[]) : []
  } catch {
    return []
  }
}

/** The orders every visitor has, as one array: what a server lists (it cannot see a tab's orders) */
const EVERYONES: Order[] = [...ORDERS]

/** The list as last read: the same array while the tab keeps the same orders (a store's snapshot for React) */
let read = { text: null as string | null, orders: EVERYONES }

/** Every order, for the list: the ones placed here first, newest first */
export const allOrders = (): Order[] => {
  const text = storedText()
  if (text !== read.text) read = { text, orders: [...placed(text).reverse(), ...ORDERS] }
  return read.orders
}

/** The orders every visitor has: the list as the server renders it, and as it hydrates */
export const everyonesOrders = () => EVERYONES

/** Whether this tab placed the order: the server could not see it */
export const placedHere = (id: string) => placed().some((order) => order.id === id)

/** What shipping costs for a subtotal */
export const shippingFor = (subtotal: number, shipping: Shipping) => (subtotal >= shipping.freeOver ? 0 : shipping.cost)

/** A price as the shop shows it: whole euros */
export const euros = (amount: number) => `€${amount}`

/** Records an order placed at checkout (sessionStorage) and returns it: H1001, H1002, … */
export const placeOrder = (lines: Required<OrderLine>[], shipTo: Order['shipTo'], shipping: number): Order => {
  const before = placed()
  const subtotal = lines.reduce((sum, line) => sum + line.price * line.qty, 0)
  const order: Order = {
    id: `H${1001 + before.length}`,
    items: lines.map(({ id, name, qty, price }) => ({ id, name, qty, price })),
    status: 'Being packed',
    shipTo,
    shipping,
    total: subtotal + shipping,
  }
  try {
    sessionStorage.setItem(PLACED, JSON.stringify([...before, order]))
  } catch {
    // Storage off: the order shows until the page reloads
  }
  return order
}

/** React Router's loader for an order: as from a server, a moment later; null for an id there is no order of */
export const loadOrder = async (id: string | undefined): Promise<Order | null> => {
  await later(100)
  return allOrders().find((order) => order.id === id) ?? null
}

/** The checkout's loader: the ports and the shipping rates, as from a server, a moment later */
export const loadShipping = async (): Promise<Shipping> => {
  await later(100)
  return SHIPPING
}
