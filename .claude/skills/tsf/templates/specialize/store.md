# The client's side of items

Additions to `.tsf/apps/tsf-client/src/lib/store.ts`. The list itself needs nothing new: `factory.value.items` arrives in every state frame. The open item is read in full once, then kept current by `item` frames.

```ts
import type { Item } from "@tsf/shared";

// In `ui`: the item open in the center, kept across reloads like activePage.
activeItem: (localStorage.getItem("tsf.activeItem") || null) as string | null,

/** Items read in full: the open one, kept current from item frames. */
export const items = reactive(new Map<string, Item>());

watch(
  () => ui.activeItem,
  (id) => localStorage.setItem("tsf.activeItem", id ?? ""),
);

/** Show an item in the center. */
export async function openItem(id: string) {
  ui.activeItem = id;
  ui.layout.page = true;
  if (items.has(id)) return;
  const item = await attempt(() => api.call<Item>("itemGet", { params: { id } }));
  if (item) items.set(item.id, item);
}
```

The list's header ripples when its shape changes. Add the items to `treeShape`, or replace what it measures:

```ts
const treeShape = (s: FactoryState) => JSON.stringify(s.items.map((i) => [i.id, i.title, i.status, i.position]));
```

`apply()` gets one more branch for the frame:

```ts
} else if (frame.type === "item") {
  items.set(frame.item.id, frame.item);
}
```

Unfocus closes the item too: set `ui.activeItem = null` in `closePage()` (the Unselect nav item, `Esc` and `tsf_ui` unfocus all go through it), and open items from `command()`'s `focus` branch when the id is an item's.
