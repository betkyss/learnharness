// The icon each nav item shows in Settings > Nav Bars, and on its button in a bar. Settings shortcuts take their tab's
// icon, or the core four mark for the core four tabs.
import type { Component } from "vue";
import {
  Activity,
  ArrowDownToLine,
  ArrowLeftRight,
  ArrowUpFromLine,
  Bot,
  Coins,
  Columns2,
  Columns3,
  DollarSign,
  FolderPlus,
  Gauge,
  Laptop,
  MessageSquarePlus,
  Minimize2,
  MoveHorizontal,
  Percent,
  Play,
  Plus,
  Settings,
  SquareDashed,
  Timer,
  Wallet,
  Wrench,
} from "@lucide/vue";
import { navItemTab, type NavItemId } from "@tsf/shared";
import type { CorePart } from "../components/CoreFourIcon.vue";
import { settingsTab } from "./settings-tabs";

const ICONS: Partial<Record<NavItemId, Component>> = {
  status: Activity,
  macbookStatus: Laptop,
  model: Bot,
  context: Percent,
  contextBar: Gauge,
  compact: Minimize2,
  newSession: MessageSquarePlus,
  spend: DollarSign,
  spendTotal: Wallet,
  runsToday: Play,
  toolCallsToday: Wrench,
  tokensIn: ArrowDownToLine,
  tokensOut: ArrowUpFromLine,
  tokensTotal: Coins,
  avgRun: Timer,
  panels: Columns3,
  modeSwitch: ArrowLeftRight,
  boardView: Columns2,
  newTicket: Plus,
  unselect: SquareDashed,
  newFolder: FolderPlus,
  settings: Settings,
  spacer: MoveHorizontal,
};

export function navIcon(id: NavItemId): { icon?: Component; part?: CorePart } {
  const tab = settingsTab(navItemTab(id));
  if (tab) return { icon: tab.icon, part: tab.part };
  return { icon: ICONS[id] };
}
