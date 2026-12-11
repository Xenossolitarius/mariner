import { useEffect, useSyncExternalStore } from 'react'
import { Link, useLoaderData, useParams, useRevalidator } from 'react-router'
import { HelmLink } from 'mariner-fe/helm/react'
import { useLighthouse } from 'mariner-fe/lighthouse/react'
import { allOrders, euros, everyonesOrders, type loadOrder, placedHere } from './data'
import { countOf } from './harbor-cart'

/** An order's status as a pill, coloured by where the order is */
export const Status = ({ status, testId }: { status: string; testId?: string }) => (
  <span className={`orders-status orders-status-${status.toLowerCase().replace(/\s+/g, '-')}`} data-testid={testId}>
    {status}
  </span>
)

/** The tab's orders change only as this tab places one, and the list is not on screen then */
const noChanges = () => () => {}

export function OrderList() {
  // The orders placed in this tab (sessionStorage) and the two every visitor has. A server cannot see the tab's: it
  // lists the two, the list hydrates with them (no mismatch), then React reads the tab's (the store's own snapshot)
  const orders = useSyncExternalStore(noChanges, allOrders, everyonesOrders)
  // How many items the cart holds (the catalog's beacon; orders only reads it here)
  const count = useLighthouse('harbor:cart', countOf)
  return (
    <section className="orders" data-testid="orders-list">
      <h1>Your orders</h1>
      <p className="orders-lede">
        <Link to="/orders/cart">Your cart</Link> holds {count} {count === 1 ? 'item' : 'items'}.
      </p>
      <ul className="orders-list">
        {orders.map((order) => (
          <li key={order.id} className="orders-row">
            <Link to={`/orders/${order.id}`}>Order {order.id}</Link>
            <Status status={order.status} />
          </li>
        ))}
      </ul>
      {/* Another app's route, by name: a plain link Helm handles */}
      <p>
        <HelmLink to="catalog:list">Back to the catalog</HelmLink>
      </p>
    </section>
  )
}

export function OrderPage() {
  // What React Router's loader gave, before the page rendered
  const order = useLoaderData<typeof loadOrder>()
  const { id } = useParams()
  const { revalidate } = useRevalidator()
  // An order this tab placed, rendered on the server (which cannot see the tab's orders): its loader runs again here
  useEffect(() => {
    if (!order && id && placedHere(id)) void revalidate()
  }, [order, id, revalidate])
  if (!order)
    return (
      <section className="orders" data-testid="order">
        <h1>No such order</h1>
        <Link to="/orders">All orders</Link>
      </section>
    )
  return (
    <section className="orders" data-testid="order">
      <div className="orders-card">
        <div className="orders-head">
          <h1>Order {order.id}</h1>
          <Status status={order.status} testId="order-status" />
        </div>
        {order.shipTo && (
          <p className="orders-ship">
            For {order.shipTo.name}, to {order.shipTo.port}: about {order.shipTo.days} days at sea.
          </p>
        )}
        <ul className="orders-items">
          {order.items.map((item) => (
            <li key={item.id}>
              <HelmLink to="catalog:item" params={{ id: item.id }}>
                {item.name}
              </HelmLink>
              {item.qty !== undefined && <span className="orders-muted"> × {item.qty}</span>}
              {item.price !== undefined && item.qty !== undefined && (
                <span className="orders-amount">{euros(item.price * item.qty)}</span>
              )}
            </li>
          ))}
        </ul>
        {order.total !== undefined && (
          <dl className="orders-sum">
            <dt>Shipping</dt>
            <dd>{order.shipping ? euros(order.shipping) : 'Free'}</dd>
            <dt>Total</dt>
            <dd data-testid="order-total">{euros(order.total)}</dd>
          </dl>
        )}
      </div>
      <p className="orders-actions">
        <Link to="/orders">All orders</Link>
        <HelmLink to="help:contact">Something wrong? Write to us</HelmLink>
      </p>
    </section>
  )
}
