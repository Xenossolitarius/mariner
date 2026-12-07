import { emit } from 'mariner-fe/lighthouse'
import { useLighthouse } from 'mariner-fe/lighthouse/react'

/** The page's cart as app1 declares it (`MarinerState`, from .mariner/mariner.d.ts); undefined until app1 loads */
type Cart = MarinerState['cart'] | undefined

// What app3 shows of the cart: each `select` re-renders the component only when its own result changes
const itemCount = (cart: Cart) => cart?.length ?? 0
const total = (cart: Cart) => cart?.reduce((sum, item) => sum + item.price, 0) ?? 0

/**
 * The cart app1 (a Vue app) owns, read with Lighthouse: app3 may not write it, so it asks app1 to empty it with
 * the 'cart:clear' event
 */
export function CartSummary() {
  const [count] = useLighthouse('cart', { select: itemCount })
  const [sum] = useLighthouse('cart', { select: total })

  return (
    <div className="cart" data-testid="app3-cart">
      <p>
        Cart: <span data-testid="cart-count">{count}</span> {count === 1 ? 'item' : 'items'}, €
        <span data-testid="cart-total">{sum}</span>
      </p>
      <button type="button" onClick={() => emit('cart:clear')} disabled={count === 0}>
        Clear cart
      </button>
    </div>
  )
}
