import { Link, useLoaderData } from 'react-router'
import { HelmLink } from 'mariner-fe/helm/react'
import { type loadOrder, orderIds } from './data'

export function OrderList() {
  return (
    <section className="orders" data-testid="orders-list">
      <h1>Your orders</h1>
      <ul>
        {orderIds.map((id) => (
          <li key={id}>
            <Link to={`/orders/${id}`}>Order {id}</Link>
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
  if (!order)
    return (
      <section className="orders" data-testid="order">
        <h1>No such order</h1>
        <Link to="/orders">All orders</Link>
      </section>
    )
  return (
    <section className="orders" data-testid="order">
      <h1>Order {order.id}</h1>
      <p data-testid="order-status">{order.status}</p>
      <ul>
        {order.items.map((item) => (
          <li key={item.id}>
            <HelmLink to="catalog:item" params={{ id: item.id }}>
              {item.name}
            </HelmLink>
          </li>
        ))}
      </ul>
      <p>
        <Link to="/orders">All orders</Link>
        <span> · </span>
        <HelmLink to="help:contact">Something wrong? Write to us</HelmLink>
      </p>
    </section>
  )
}
