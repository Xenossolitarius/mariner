declare module 'navigator:app1' {

  import { NavigatorProps } from "mariner-fe/navigator";
  /** One item of the cart (whole euros: the demo has no rounding to do) */
  type CartItem = {
    id: string;
    name: string;
    price: number;
  };
  global {
    interface MarinerState {
      /** What the shopper added, in order: app1 owns it */
      cart: CartItem[];
    }
    interface MarinerEvents {
      /** app1 added an item to the cart */
      'cart:add': CartItem;
      /** Asks app1, the cart's owner, to empty it */
      'cart:clear': void;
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
declare module 'navigator:envs' {

  export const MARINER_GLOBAL_VARIABLE: any;
}
declare module 'navigator:lazy' {

  export const lazy: () => void;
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
  'tailwind-vue': import('mariner-fe/navigator').NavigatorProps<typeof import('navigator:tailwind-vue').navigator>
}