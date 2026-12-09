<?php

/*
 * The middleware tests' pages, kept byte for byte: a PHP file, so no formatter rewrites them (the rendered page's
 * lines run past 120 characters; phpcs.xml.dist leaves this folder out)
 */

return [
    // Two ssr islands (props from an attribute, from a script child) and one without ssr
    'shop' => <<<'HTML'
<!DOCTYPE html>
<html>
<head>
  <title>Shop</title>
</head>
<body>
  <mariner-island name="catalog" id="catalog-1" ssr props='{"category":"boots"}'><p>…</p></mariner-island>
  <mariner-island ssr name="cart">
    <script type="application/json">{"currency":"EUR"}</script>
    <p>Loading the cart…</p>
  </mariner-island>
  <mariner-island name="promo"><p>Promo</p></mariner-island>
</body>
</html>
HTML,

    // The shop page with shopAnswer() put in
    'shop-rendered' => <<<'HTML'
<!DOCTYPE html>
<html>
<head>
  <title>Shop</title>
<link rel="stylesheet" href="/mfe/catalog/style-1.css" data-mariner-css="catalog"></head>
<body>
  <mariner-island name="catalog" id="catalog-1" ssr props='{"category":"boots"}' src="/mfe/catalog/navigator-v1.js"><ul>boots</ul></mariner-island>
  <mariner-island ssr name="cart" src="/mfe/cart/navigator-v1.js"><script type="application/json">{"currency":"EUR"}</script><p>3 items</p></mariner-island>
  <mariner-island name="promo"><p>Promo</p></mariner-island>
</body>
</html>
HTML,
];
