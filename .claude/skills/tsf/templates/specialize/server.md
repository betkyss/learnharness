# The server's side of items, beyond the store

Four files change, all under `.tsf/apps/tsf-server/`.

`src/factory/deps.ts`: the store on `FactoryDeps`, so routes, tools and the cron gate all reach the same one.

```ts
import type { ItemStore } from "./items.ts";
// in FactoryDeps:
items: ItemStore;
```

`src/factory/factory.ts`, in `openFactory`: build it next to `PageStore`, hand it to `deps`, and put the list in `state()`.

```ts
const items = new ItemStore(db, bus);
const deps: FactoryDeps = { /* ... */ items /* ... */ };
function state(): FactoryState {
  return { /* ... */ items: items.list() /* ... */ };
}
```

`src/http/errors.ts`: the error's name in `CALLER_ERRORS` turns it into a 400 with its message. Without it, every `ItemError` reaches the caller as a 500 "Internal error".

```ts
const CALLER_ERRORS = new Set(["SettingsError", "PageError", "PromptError", "ConversationBusy", "ItemError"]);
```

`src/http/routes.ts`: one handler per route in `ROUTES`. `routes()` returns `Record<RouteId, RequestHandler>`, so a route without a handler does not compile. Paste these into its return object; they use the file's `body`, `str`, `param` and `notFound` helpers. Handlers stay thin: validate, then call the same store the agent's tools call.

```ts
itemGet: (req, res) => {
  const item = factory.items.get(param(req.params.id));
  if (!item) throw notFound(`No item ${req.params.id}`);
  res.json(item);
},
itemCreate: (req, res) => {
  const b = body(req);
  res.status(201).json(factory.items.create({ title: str(b, "title", 80) ?? "", notes: str(b, "notes", 40_000) }));
},
```
