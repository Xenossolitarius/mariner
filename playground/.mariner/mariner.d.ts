declare module 'navigator:app1' {

  export const cargo: any;
  export const navigator: import("mariner-fe/navigator").Navigator;
}
declare module 'navigator:app2' {

  export const navigator: import("mariner-fe/navigator").Navigator;
}
declare module 'navigator:app3' {

  export const navigator: import("mariner-fe/navigator").Navigator;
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

  export const navigator: import("mariner-fe/navigator").Navigator;
}