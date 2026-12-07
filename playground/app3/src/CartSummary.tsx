import { lighthouse, type ValueOf } from 'mariner-fe/lighthouse'
import { useLighthouse } from 'mariner-fe/lighthouse/react'

/**
 * The page's cart as app1 declares it (`MarinerState`, from .mariner/mariner.d.ts); undefined until app1 loads on a
 * page whose import map does not carry its initial value
 */
type Cart = ValueOf<MarinerState['cart']> | undefined

// What app3 shows of the cart: each `select` re-renders the component only when its own result changes
const itemCount = (cart: Cart) => cart?.length ?? 0
const total = (cart: Cart) => cart?.reduce((sum, item) => sum + item.price, 0) ?? 0

/**
 * The cart app1 (a Vue app) defines, read with Lighthouse: app3 may not set it, so it empties it with the cart's
 * `clear` action (app1's code, app3's call)
 */
export function CartSummary() {
  const count = useLighthouse('cart', itemCount)
  const sum = useLighthouse('cart', total)

  return (
    <div className="cart" data-testid="app3-cart">
      <p>
        Cart: <span data-testid="cart-count">{count}</span> {count === 1 ? 'item' : 'items'}, €
        <span data-testid="cart-total">{sum}</span>
      </p>
      <button type="button" onClick={() => lighthouse('cart').clear()} disabled={count === 0}>
        Clear cart
      </button>
    </div>
  )
}
