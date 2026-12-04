// shared/src/items.ts: what the server, the client and the CLI agree on about items. Export it from
// shared/src/index.ts with `export * from "./items.ts";`.

export const ITEM_STATUSES = ["new", "working", "done"] as const;
export type ItemStatus = (typeof ITEM_STATUSES)[number];

/** What the list needs: it rides in every state frame, so keep it small. */
export interface ItemMeta {
  id: string;
  title: string;
  status: ItemStatus;
  position: number;
  createdAt: number;
  updatedAt: number;
}

/** The whole item, read when it opens in the center and kept current by `item` frames. */
export interface Item extends ItemMeta {
  notes: string;
}

// shared/src/api.ts, two additions:
//
//   import type { Item, ItemMeta } from "./items.ts";
//
//   export interface FactoryState {
//     ...
//     /** Every item, without notes. */
//     items: ItemMeta[];
//   }
//
//   export type Frame =
//     ...
//     | { type: "item"; item: Item };
//
// shared/src/routes.ts, in ROUTES (RouteId follows, and routes() in the server must then handle both):
//
//   itemGet: { method: "GET", path: "/v1/items/:id" },
//   itemCreate: { method: "POST", path: "/v1/items" },
