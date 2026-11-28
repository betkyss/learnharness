"use client";

import type { RefObject } from "react";
import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import {
	BACKGROUND_MODEL_ROLES, ROLE_SLOT, resolveModelSpec, resolveModelSpeed,
	type AgentSettings, type BackgroundModelRole, type ModelCatalogResponse, type ModelsSettings, type RoleModelOverride,
} from "@/src/core";
import { MenuShell } from "@/components/menu-shell";
import { connectedModelEntry } from "@/components/model-catalog";
import { supportedThinkingLevel } from "@/components/thinking-default";
import { prettyModel } from "@/components/usage-format";
import { ChatGPTBackgroundAccess } from "./chatgpt-connection";
import { SettingsGroup, SettingsMenuTrigger, SettingsRow } from "./controls";
import { MODEL_MENU_CLASS, ModelMenuList, ThinkingMenuList } from "./model-menu";
import { SpeedControl } from "./speed-menu";
import { NativeSubscriptionBackgroundAccess } from "./subscription-connections";

const roleNames: Record<BackgroundModelRole, string> = {
	researcher: "Researcher", demoBuilder: "Demo builder", visualMaker: "Visual maker",
	extractor: "Extractor", auditor: "Auditor", pdfReader: "PDF reader", sideQuestion: "Side questions",
};

export type RoleMenu = { target: BackgroundModelRole; kind: "role-model" | "role-thinking" };

interface RoleModelSettingsProps {
	agent?: AgentSettings;
	models?: ModelsSettings;
	catalog?: ModelCatalogResponse;
	advanced: boolean;
	menu?: RoleMenu;
	onOpen: (menu?: RoleMenu) => void;
	anchorRef: RefObject<HTMLDivElement | null>;
	saving: boolean;
	onChange: (next: AgentSettings, dismiss: boolean, confirms: (stored: AgentSettings) => boolean) => void;
}

export function RoleModelSettings({ agent, models, catalog, advanced, menu, onOpen, anchorRef, saving, onChange }: RoleModelSettingsProps) {
	const rows = BACKGROUND_MODEL_ROLES.map(role => {
		const override = agent?.models?.[role];
		const spec = resolveModelSpec(role, override, models);
		const conversation = role === "sideQuestion";
		const useConversationSpeed = conversation && !override?.model && (override?.speed !== undefined || spec?.provider === "chatgpt");
		if (!advanced && spec?.provider !== "chatgpt" && !useConversationSpeed) return null;
		const slot = ROLE_SLOT[role];
		const inheritedModel = models?.[slot]?.model;
		const source = conversation ? "conversation model" : slot.charAt(0).toUpperCase() + slot.slice(1);
		// A conversation may override Strong. Global Settings doesn't own
		// the chat record, so it mustn't label Strong as the side chat's model.
		const current = conversation ? override?.model : spec;
		const entry = connectedModelEntry(catalog, current);
		const preference = conversation ? override?.thinkingLevel : spec?.thinkingLevel;
		const level = entry && (!conversation || preference !== undefined)
			? supportedThinkingLevel(preference, entry.supportedLevels)
			: preference;
		const modelName = current && prettyModel(current.id);
		const hint = advanced && override?.model ? undefined : modelName;
		const open = menu?.target === role ? menu.kind : undefined;
		const triggerId = `role-model-${role}`;
		const modelLabel = override?.model ? prettyModel(override.model.id) : `Use ${source}`;

		function speedFor(model: RoleModelOverride["model"]): Pick<RoleModelOverride, "speed"> {
			if (!model || override?.speed === undefined) return {};
			const speed = resolveModelSpeed(model.provider, model.id, override.speed);
			return speed ? { speed } : {};
		}

		function saveRole(next: RoleModelOverride, dismiss = false) {
			const overrides = { ...agent?.models };
			if (Object.keys(next).length) overrides[role] = next;
			else delete overrides[role];
			onChange({ ...agent, models: overrides }, dismiss, stored => {
				const actual = stored.models?.[role];
				return actual?.model?.provider === next.model?.provider && actual?.model?.id === next.model?.id
					&& actual?.thinkingLevel === next.thinkingLevel && actual?.speed === next.speed;
			});
		}
		const saveLevel = (thinkingLevel: ThinkingLevel) => saveRole({ ...override, thinkingLevel }, true);

		return <SettingsRow key={role} label={roleNames[role]} hint={hint} testid={`role-row-${role}`}>
			<div ref={open ? anchorRef : undefined} className="relative flex min-w-0 max-w-full flex-wrap items-center gap-2">
				{advanced && <>
					{!conversation && override?.model && <>
						<ChatGPTBackgroundAccess provider={override.model.provider} />
						<NativeSubscriptionBackgroundAccess provider={override.model.provider} />
					</>}
					<SettingsMenuTrigger
						aria-label={`${roleNames[role]} model, ${modelLabel}`} aria-expanded={open === "role-model"} data-testid={triggerId}
						title={current && `${current.provider}:${current.id}`}
						value={modelLabel}
						onClick={() => onOpen(open === "role-model" ? undefined : { target: role, kind: "role-model" })}
					/>
					<SettingsMenuTrigger
						value={level ?? "Thinking"} aria-label={`${roleNames[role]} thinking${level ? `, ${level}` : ""}`}
						data-testid={`role-thinking-${role}`} aria-expanded={open === "role-thinking"}
						disabled={!entry?.supportedLevels.length || saving}
						onClick={() => onOpen(open === "role-thinking" ? undefined : { target: role, kind: "role-thinking" })}
					/>
					{open === "role-thinking" && <MenuShell anchorTestid={`role-thinking-${role}`} testid={`role-thinking-menu-${role}`} pending={saving}
						preferredSide="down" menuClass="flex w-44 flex-col gap-0.5 rounded-xl border border-border lh-menu-surface p-2 text-xs shadow-xl"
						onClose={() => { onOpen(); return "closed"; }}>
						<ThinkingMenuList levels={entry?.supportedLevels ?? []} effectiveLevel={level} disabled={saving} onPick={saveLevel} />
					</MenuShell>}
					{open === "role-model" && <MenuShell anchorTestid={triggerId} testid={`role-model-menu-${role}`} preferredSide="down" pending={saving}
						menuClass={MODEL_MENU_CLASS} onClose={() => { onOpen(); return "closed"; }}>
						<ModelMenuList
							models={catalog?.models} providers={catalog?.providers}
							effectiveId={current?.id} effectiveProvider={current?.provider}
							vision={slot === "vision"} disabled={saving}
							inherit={{
								label: `Use ${source}`,
								modelName: !conversation && inheritedModel ? prettyModel(inheritedModel.id) : undefined,
								selected: !override?.model,
								onPick: () => {
									if (!override?.model && override?.thinkingLevel === undefined) { onOpen(); return; }
									const kept = conversation && override?.speed ? { speed: override.speed } : speedFor(inheritedModel);
									saveRole(kept, true);
								},
							}}
							onPick={model => {
								saveRole({
									model: { provider: model.provider, id: model.id },
									...speedFor(model),
									...(override?.thinkingLevel !== undefined && { thinkingLevel: supportedThinkingLevel(override.thinkingLevel, model.supportedLevels) }),
								});
							}}
							reasoning={{ effectiveLevel: level, onPick: (_model, thinkingLevel) => saveLevel(thinkingLevel) }}
						/>
					</MenuShell>}
				</>}
				<fieldset className="contents" disabled={saving}>
					<SpeedControl provider={spec?.provider} modelId={spec?.id}
						value={override?.speed} inherited={models?.[slot]?.speed} conversation={useConversationSpeed}
						inheritLabel={useConversationSpeed ? "conversation speed" : source}
						testid={`role-speed-${role}`} onOpen={() => onOpen()} onPick={speed => {
							const next = { ...override };
							if (speed === undefined) delete next.speed;
							else next.speed = speed;
							saveRole(next);
						}} />
				</fieldset>
			</div>
		</SettingsRow>;
	});
	if (!rows.some(Boolean)) return null;
	return <SettingsGroup label={advanced ? "Role models" : "Worker speeds"} testid={advanced ? "group-role-models" : "group-worker-speeds"}>{rows}</SettingsGroup>;
}
