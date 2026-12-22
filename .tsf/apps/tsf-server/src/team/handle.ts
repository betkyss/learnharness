// What a member factory knows about the team it is on: itself (MemberContext) and the team's API (TeamHandle), which
// every tool, job and route of a member reaches as deps.team. Reading another member is always read-only; changing a
// member's settings and interrupting its agent are for the Lead's tools.
import type { MemberPaths } from "@tsf/shared/node";
import type { CronJob, CronStatus, FactoryState, JobRunInfo, MemberCard, MemberEntry, Settings, SettingsPatch, TeamSettings, TeamSettingsPatch, TraceRun, TranscriptItem } from "@tsf/shared";
import type { ListProvider } from "../factory/lists.ts";
import type { LookSource } from "../factory/settings.ts";
import type { SendResult, TeamService } from "./service.ts";

export interface MemberContext {
  id: string;
  /** Its entry in the team settings, as of now. */
  entry(): MemberEntry;
  /** Whether it leads the team: the Lead-only tools register only then. */
  lead: boolean;
  paths: MemberPaths;
  /** The team's look, through this member's settings. */
  look: LookSource;
  /** What its empty settings file reads as. */
  defaults: Settings;
}

/** Another member, read-only. */
export interface MemberView {
  id: string;
  entry: MemberEntry;
  lead: boolean;
  card(): MemberCard;
  state(): FactoryState;
  settings(): Settings;
  list: ListProvider;
  cron(): CronStatus[];
  jobRuns(limit?: number): JobRunInfo[];
  traces(limit?: number): { spend: { today: number; total: number }; runs: TraceRun[] };
  /** The newest items of its transcript. */
  transcript(limit?: number): Promise<TranscriptItem[]>;
}

export interface TeamHandle {
  settings(): TeamSettings;
  /** Problems in the team settings, such as a roster change that needs a restart. */
  warnings(): string[];
  readonly lead: string;
  service: TeamService;
  /** Every member's card, in switcher order. */
  cards(): MemberCard[];
  /** A member's read-only view. Throws on an unknown id, listing the members. */
  member(id: string): MemberView;
  /** The team's own settings (name, engineerName, communication, switcher), like PATCH /v1/team. */
  patchTeam(patch: TeamSettingsPatch): TeamSettings;
  /** The Lead's reach: change a member's settings, or stop or steer its agent. */
  patchSettings(id: string, patch: SettingsPatch): Settings;
  updateCron(id: string, cronId: string, change: { enabled?: boolean; schedule?: string }): CronJob;
  abort(id: string): Promise<void>;
  /** The Lead's notice to a member that its settings changed: in one open "Settings" conversation with it. */
  noticeTo(id: string, text: string, requestId: string): SendResult;
  /** The team's conversation prompt: one file every member's prompt carries. */
  conversationPrompt(): { path: string; template: string };
  setConversationPrompt(template: string): { path: string; template: string };
  /** Bring a member to the front on every open screen. */
  ui(command: { action: "member"; id: string }): void;
}
