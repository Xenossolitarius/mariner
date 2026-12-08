import { type FormEvent, useId, useRef, useState } from 'react'
import { Link, useLoaderData, useNavigate } from 'react-router'
import { HelmLink, useLeaveGuard } from 'mariner-fe/helm/react'
import { lighthouse } from 'mariner-fe/lighthouse'
import { useLighthouse } from 'mariner-fe/lighthouse/react'
import { euros, type loadShipping, placeOrder, shippingFor } from './data'
import { linesOf, subtotalOf } from './harbor-cart'

/** Nothing in the cart: a way back to the catalog */
const Empty = ({ title, testId }: { title: string; testId: string }) => (
  <section className="orders" data-testid={testId}>
    <h1>{title}</h1>
    <div className="orders-card orders-empty">
      <p>Your cart is empty: nothing in the hold yet.</p>
      <HelmLink to="catalog:list" className="orders-button">
        Browse the catalog
      </HelmLink>
    </div>
  </section>
)

export function CartPage() {
  // The catalog's beacon, read here and changed through its actions: orders is not its owner
  const lines = useLighthouse('harbor:cart', linesOf)
  const cart = lighthouse('harbor:cart')
  if (lines.length === 0) return <Empty title="Your cart" testId="cart" />
  return (
    <section className="orders" data-testid="cart">
      <h1>Your cart</h1>
      <div className="orders-card">
        <ul className="orders-lines">
          {lines.map(({ id, name, price, qty }) => (
            <li key={id} className="orders-line" data-line={id}>
              <span className="orders-line-name">
                <HelmLink to="catalog:item" params={{ id }}>
                  {name}
                </HelmLink>
                <span className="orders-muted">{euros(price)} each</span>
              </span>
              <span className="orders-qty" role="group" aria-label={`How many: ${name}`}>
                <button type="button" aria-label={`One less: ${name}`} onClick={() => cart.remove(id)}>
                  −
                </button>
                <output data-testid="qty">{qty}</output>
                <button type="button" aria-label={`One more: ${name}`} onClick={() => cart.add({ id, name, price })}>
                  +
                </button>
              </span>
              <span className="orders-amount">{euros(price * qty)}</span>
            </li>
          ))}
        </ul>
        <dl className="orders-sum">
          <dt>Subtotal</dt>
          <dd data-testid="cart-total">{euros(subtotalOf(lines))}</dd>
        </dl>
        <p className="orders-note">Shipping is worked out at checkout: free on orders over €50.</p>
      </div>
      <p className="orders-actions">
        <HelmLink to="catalog:list">Keep shopping</HelmLink>
        <Link to="/orders/checkout" className="orders-button">
          Checkout
        </Link>
      </p>
    </section>
  )
}

export function CheckoutPage() {
  // The loader's ports and rates, there before the page rendered
  const shipping = useLoaderData<typeof loadShipping>()
  const lines = useLighthouse('harbor:cart', linesOf)
  const navigate = useNavigate()
  const [name, setName] = useState('')
  const [portId, setPortId] = useState('')
  const [placed, setPlaced] = useState<string>()
  const ids = { name: useId(), port: useId() }
  // Set as the order is placed: the navigation to it is no leaving to ask about
  const done = useRef(false)

  // Details typed but no order placed: asked before any navigation that leaves the checkout (a link of any app, back
  // and forward, React Router's own links, which `pageGuardsFirst` holds until the page's guards answer)
  useLeaveGuard(
    () => done.current || (!name.trim() && !portId) || confirm('Leave the checkout? Your details are not saved.'),
  )

  if (placed)
    return (
      <section className="orders" data-testid="checkout">
        <h1>Checkout</h1>
        <p className="orders-card" role="status">
          Order {placed} placed: casting off…
        </p>
      </section>
    )
  if (lines.length === 0) return <Empty title="Checkout" testId="checkout" />

  const subtotal = subtotalOf(lines)
  const cost = shippingFor(subtotal, shipping)
  const port = shipping.ports.find((one) => one.id === portId)

  const place = (event: FormEvent) => {
    event.preventDefault()
    if (!port || !name.trim()) return
    // Recorded for the tab (the order's page finds it after a reload), the cart emptied through its action, then
    // the order's page: React Router's navigation, Helm's for the page
    const order = placeOrder(lines, { name: name.trim(), port: port.name, days: port.days }, cost)
    done.current = true
    setPlaced(order.id)
    lighthouse('harbor:cart').clear()
    void navigate(`/orders/${order.id}`)
  }

  return (
    <section className="orders" data-testid="checkout">
      <h1>Checkout</h1>
      <div className="orders-checkout">
        <form className="orders-card orders-form" onSubmit={place}>
          <div className="orders-field">
            <label htmlFor={ids.name}>Name on the order</label>
            <input
              id={ids.name}
              name="name"
              autoComplete="name"
              required
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          </div>
          <div className="orders-field">
            <label htmlFor={ids.port}>Port of delivery</label>
            <select
              id={ids.port}
              name="port"
              required
              value={portId}
              onChange={(event) => setPortId(event.target.value)}
            >
              <option value="">Choose a port…</option>
              {shipping.ports.map((one) => (
                <option key={one.id} value={one.id}>
                  {one.name} · {one.days} days
                </option>
              ))}
            </select>
          </div>
          <button type="submit" className="orders-button" disabled={!port || !name.trim()}>
            Place order
          </button>
        </form>
        <div className="orders-card orders-summary" aria-label="Order summary" role="region">
          <ul className="orders-items">
            {lines.map((line) => (
              <li key={line.id}>
                <span>
                  {line.name} <span className="orders-muted">× {line.qty}</span>
                </span>
                <span className="orders-amount">{euros(line.price * line.qty)}</span>
              </li>
            ))}
          </ul>
          <dl className="orders-sum">
            <dt>Subtotal</dt>
            <dd>{euros(subtotal)}</dd>
            <dt>Shipping</dt>
            <dd data-testid="shipping">{cost ? euros(cost) : 'Free'}</dd>
            <dt>Total</dt>
            <dd data-testid="checkout-total">{euros(subtotal + cost)}</dd>
          </dl>
        </div>
      </div>
      <p className="orders-actions">
        <Link to="/orders/cart">Back to the cart</Link>
      </p>
    </section>
  )
}
