// The list registry (Level 3): each member's `list` picks the left list and the center focus. Pages is Level 2's list;
// conversations is the Lead's. A Running Factory adds its own kind here (kanban, support) next to its components, and
// the store's listItems() and openItem() learn its items. Hotkeys 1 to 9, tsf_ui focus and unfocus, and the bar
// labels all ask the active list.
import type { Component } from "vue";
import { NAV_BARS, type FactoryState, type ListKind, type NavBarId } from "@tsf/shared";
import ConversationStage from "../components/team/ConversationStage.vue";
import ConversationsList from "../components/team/ConversationsList.vue";
import KanbanBoard from "../components/KanbanBoard.vue";
import TicketStage from "../components/TicketStage.vue";
import PageStage from "../components/PageStage.vue";
import PagesList from "../components/PagesList.vue";

export interface ListView {
  /** The left list. */
  list: Component;
  /** The center: the open item. */
  stage: Component;
  /** What the list bar and the center bar are called in Settings > Nav Bars. */
  bars: (state: FactoryState | null) => Partial<Record<NavBarId, string>>;
}

export const LISTS: Partial<Record<ListKind, ListView>> = {
  kanban: { list: KanbanBoard, stage: TicketStage, bars: () => ({ pages: "Kanban", center: "Ticket" }) },
  pages: { list: PagesList, stage: PageStage, bars: (s) => ({ pages: s?.settings.pages.label ?? "Pages" }) },
  conversations: { list: ConversationsList, stage: ConversationStage, bars: () => ({ pages: "Conversations", center: "Conversation" }) },
};

/** The member's list view; a kind with no view yet shows pages. */
export const listView = (kind: ListKind | undefined): ListView => (kind && LISTS[kind]) || LISTS.pages!;

/** A nav bar's name for this member. */
export const barName = (id: NavBarId, state: FactoryState | null): string =>
  listView(state?.member.list).bars(state)[id] ?? NAV_BARS.find((b) => b.id === id)!.label;
