// What `lit-server.ts` renders for the tests' components (`lit-server.test.ts` checks each, byte for byte), so the
// browser's tests (jsdom: no Lit server there) hydrate the server's real HTML

/** `createLitNavigator(Counter, { name: 'counter' })` rendered with `{ title: 'Hello <b>', start: 3 }` */
export const COUNTER_HTML =
  '<!--lit-part Sq1/kTj1oeA=--><!--lit-node 0--><mariner-counter ><template shadowroot="open" shadowrootmode="open" shadowrootclonable><style>\n    p {\n      color: teal;\n    }\n  </style><!--lit-part xCZynB1KoPA=--><p>\n      <!--lit-part-->Hello &lt;b&gt;<!--/lit-part-->: <!--lit-node 2--><button ><!--lit-part-->3<!--/lit-part--></button>\n      <!--lit-node 4--><lit-fixture-badge  defer-hydration><template shadowroot="open" shadowrootmode="open" shadowrootclonable><style>\n    span {\n      font-weight: bold;\n    }\n  </style><!--lit-part 94tjhjhkEYE=--><span><!--lit-part-->Hello &lt;b&gt;<!--/lit-part--></span><!--/lit-part--></template></lit-fixture-badge>\n    </p><!--/lit-part--></template></mariner-counter><!--/lit-part-->'

/** `createLitNavigator(List, { name: 'list' })` rendered with `{ items: ['a', 'b'] }` */
export const LIST_HTML =
  '<!--lit-part KedFY9vEUHc=--><!--lit-node 0--><mariner-list ><template shadowroot="open" shadowrootmode="open" shadowrootclonable><!--lit-part dlPlmpnEU7c=--><ul>\n          <!--lit-part--><!--lit-part PuAyB/F8cHw=--><li><!--lit-part-->a<!--/lit-part--></li><!--/lit-part--><!--lit-part PuAyB/F8cHw=--><li><!--lit-part-->b<!--/lit-part--></li><!--/lit-part--><!--/lit-part-->\n        </ul><!--/lit-part--></template></mariner-list><!--/lit-part-->'

/** `createLitNavigator(Holder, { name: 'shop' })` rendered with `{ n: 1 }` */
export const HOLDER_HTML =
  '<!--lit-part aTIMhfuyDBU=--><!--lit-node 0--><mariner-shop ><template shadowroot="open" shadowrootmode="open" shadowrootclonable><!--lit-part oTjtoF2/zVo=--><!--lit-node 0--><button ><!--lit-part-->0<!--/lit-part--></button> <!--lit-part BM/JNPoZHZc=--><!--lit-node 0--><mariner-island\n      id="inner-1"\n      name="inner"\n      \n      loading="eager"\n      \n      props="{&quot;n&quot;:1}"\n      class="cart"\n      >Loading &lt;inner&gt;</mariner-island\n    ><!--/lit-part--><?><!--/lit-part--></template></mariner-shop><!--/lit-part-->'

/** `createLitNavigator(Reader, { name: 'lit-hyd' })` rendered with the beacon `lit:hydrate` at 5 */
export const READER_HTML =
  '<!--lit-part agVkkHitsIA=--><!--lit-node 0--><mariner-lit-hyd ><template shadowroot="open" shadowrootmode="open" shadowrootclonable><!--lit-part zRvOSEJDeXc=--><button><!--lit-part-->5<!--/lit-part--></button><!--/lit-part--></template></mariner-lit-hyd><!--/lit-part-->'

/** `createLitNavigator(RouteReader, { name: 'lit-route' })` rendered off `help:topic` (no page URL) */
export const ROUTE_HTML =
  '<!--lit-part qlZWezhp8AY=--><!--lit-node 0--><mariner-lit-route ><template shadowroot="open" shadowrootmode="open" shadowrootclonable><!--lit-part D+zQO/eJzKs=--><!--lit-node 0--><a href="/help/tides" ><!--lit-part-->none<!--/lit-part--></a><!--/lit-part--></template></mariner-lit-route><!--/lit-part-->'
