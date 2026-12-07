declare module 'navigator:app1' {

  import { NavigatorProps } from "mariner-fe/navigator";
  /** One item of the cart (whole euros: the demo has no rounding to do) */
  type CartItem = {
    id: string;
    name: string;
    price: number;
  };
  /**
   * The cart: empty until something is added, kept for the tab (a reload keeps it) and shared with the page's other
   * tabs. Its `initial` is a literal, so the import maps carry it: another app reads `[]` before app1 has loaded
   */
  const cart: import("mariner-fe/lighthouse").Beacon<CartItem[], {
    /** Adds the item: a new array, as beacons are shallow (never push into the array the beacon holds) */
    add: (items: CartItem[], item: CartItem) => CartItem[];
    /** Empties the cart */
    clear: () => CartItem[];
  }>;
  global {
    interface MarinerState {
      /** What the shopper added, in order: app1 defines it */
      cart: typeof cart;
    }
    interface MarinerEvents {
      /** app1 added an item to the cart */
      'cart:add': CartItem;
    }
  }
  export const cargo: any;
  export const navigator: import("mariner-fe/navigator").Navigator<{
    readonly title?: string;
  }>;
  /** app1's props: a title in place of "APP 1" (App.vue's) */
  export type App1Props = NavigatorProps<typeof navigator>;
  export type { CartItem };
}
declare module 'navigator:app2' {

  export const navigator: import("mariner-fe/navigator").Navigator<{}>;
}
declare module 'navigator:app3' {

  /** What a host page (or an island's props) gives app3: a title in place of "Vite + React" */
  type AppProps = {
    title?: string;
  };
  export const navigator: import("mariner-fe/navigator").Navigator<AppProps>;
  export {};
}
declare module 'navigator:catalog' {

  export const navigator: import("mariner-fe/navigator").Navigator<{}>;
}
declare module 'navigator:envs' {

  export const MARINER_GLOBAL_VARIABLE: any;
}
declare module 'navigator:help' {

  export const navigator: import("mariner-fe/navigator").Navigator<{}>;
}
declare module 'navigator:lazy' {

  export const lazy: () => void;
}
declare module 'navigator:orders' {

  export const navigator: import("mariner-fe/navigator").Navigator<Record<string, never>>;
}
declare module 'navigator:shared' {

  export const pinia: import("pinia").Pinia;
  export const useCounter: import("pinia").StoreDefinition<"counter", {
    counter: number;
  }, {}, {
    update(): void;
  }>;
}
declare module 'navigator:tailwind-vue' {

  export const navigator: import("mariner-fe/navigator").Navigator<{}>;
}
/** The props of each app's navigator, for typed <mariner-island> elements (`MarinerIslandElement<'app1'>`) */
interface MarinerIslands {
  'app1': import('mariner-fe/navigator').NavigatorProps<typeof import('navigator:app1').navigator>
  'app2': import('mariner-fe/navigator').NavigatorProps<typeof import('navigator:app2').navigator>
  'app3': import('mariner-fe/navigator').NavigatorProps<typeof import('navigator:app3').navigator>
  'catalog': import('mariner-fe/navigator').NavigatorProps<typeof import('navigator:catalog').navigator>
  'help': import('mariner-fe/navigator').NavigatorProps<typeof import('navigator:help').navigator>
  'orders': import('mariner-fe/navigator').NavigatorProps<typeof import('navigator:orders').navigator>
  'tailwind-vue': import('mariner-fe/navigator').NavigatorProps<typeof import('navigator:tailwind-vue').navigator>
}
/** Each app's routes by 'app:name', with their params: mariner-fe/helm's helm(key), useHelm(key), href, navigate and HelmLink check them */
interface MarinerRoutes {
  /** /catalog */
  'catalog:list': {}
  /** /catalog/:id */
  'catalog:item': { id: string }
  /** /help */
  'help:index': {}
  /** /help/contact */
  'help:contact': {}
  /** /help/:topic */
  'help:topic': { topic: string }
  /** /orders */
  'orders:list': {}
  /** /orders/:id */
  'orders:order': { id: string }
}