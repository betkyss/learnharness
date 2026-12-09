# Specialize: a list of items, end to end

The smallest correct wiring for a Running Factory's own list: a table in `tsf.sqlite`, a store that streams its changes, two routes, a field in the factory state, the client's copy and a list component. Rename "item" to the thing your factory works on (ticket, signal, run) and grow it from here. [configure.md](../../cookbooks/configure.md) step 2 says when to use each piece.

Every path below is relative to `.tsf/apps/`. Paste in this order: shared first, so the server and the client compile against it.

| Template | Goes into | What it adds |
|---|---|---|
| [shared.ts](shared.ts) | `shared/src/items.ts` (plus `export * from "./items.ts";` in `shared/src/index.ts`), then two lines in `shared/src/api.ts` and two in `shared/src/routes.ts` | The types, the `item` frame, the `items` state field, the routes |
| [items.ts](items.ts) | `tsf-server/src/factory/items.ts`, its table at the end of `MIGRATIONS` in `tsf-server/src/factory/db.ts` | The store, its error class, the frames it emits |
| [server.md](server.md) | `tsf-server/src/factory/deps.ts`, `factory.ts`, `src/http/errors.ts`, `src/http/routes.ts` | The service on `FactoryDeps`, the state field, the 400 for its errors, the handlers |
| [store.md](store.md) | `tsf-client/src/lib/store.ts` | The open item, the `item` frame in `apply()`, the list's pulse |
| [ItemsList.vue](ItemsList.vue) | `tsf-client/src/components/ItemsList.vue`, in place of `PagesList.vue` in `App.vue` | The list on the left |

Then the extension (a tool per route, [add-extension.md](../../cookbooks/add-extension.md)), the CLI (`tsf items`), the center that shows the open item, and the checklist in [client-ui.md](../../cookbooks/client-ui.md#replace-the-list-and-the-page).

Worked examples at full size: `tsf-1-kanban` (tickets: `src/factory/tickets.ts`, `shared/src/kanban.ts`, `KanbanBoard.vue`, `TicketStage.vue`) and a dependency watcher (signals found by its own scan, a guard hook and an approval pinned to a commit).
