// kanban_settings: read and update settings.kanban (parity with Settings > Kanban & Deploy).
import { StringEnum, Type } from "@earendil-works/pi-ai";
import { defineAppTool, toolError, toolText } from "#durable";
import type { FactoryDeps } from "../../../src/factory/deps.ts";

export function kanbanSettingsTool(deps: FactoryDeps) {
  return defineAppTool({
    name: "kanban_settings",
    description:
      "Read or update the Kanban SDLC, upstream sync, and MacBook deploy settings (baseBranch, remote, upstreamRemote, upstreamUrl, upstreamBranch, pushOnMerge, sshHost, remoteAppPath, remoteBackupDir, remoteServiceLabel, remoteHealthUrl, probeIntervalSec).",
    parameters: Type.Object({
      action: StringEnum(["read", "update"] as const),
      base_branch: Type.Optional(Type.String()),
      remote: Type.Optional(Type.String()),
      upstream_remote: Type.Optional(Type.String()),
      upstream_url: Type.Optional(Type.String()),
      upstream_branch: Type.Optional(Type.String()),
      push_on_merge: Type.Optional(Type.Boolean()),
      ssh_host: Type.Optional(Type.String()),
      remote_app_path: Type.Optional(Type.String()),
      remote_backup_dir: Type.Optional(Type.String()),
      remote_service_label: Type.Optional(Type.String()),
      remote_health_url: Type.Optional(Type.String()),
      probe_interval_sec: Type.Optional(Type.Integer({ minimum: 15, maximum: 3600 })),
    }),
    enums: { action: ["read", "update"] as const },
    example: { action: "read" },
    execute: async (args) => {
      try {
        if (args.action === "read") {
          const k = deps.settings.get().kanban;
          const st = deps.deploy.status();
          return toolText(
            [
              `baseBranch: ${k.baseBranch}  remote: ${k.remote}  pushOnMerge: ${k.pushOnMerge}`,
              `upstream: ${k.upstreamRemote}/${k.upstreamBranch} (${k.upstreamUrl})`,
              `sshHost: ${k.sshHost} (${st.reachable ? "online" : "offline"})  probeIntervalSec: ${k.probeIntervalSec}`,
              `remoteAppPath: ${k.remoteAppPath}`,
              `remoteBackupDir: ${k.remoteBackupDir}`,
              `remoteServiceLabel: ${k.remoteServiceLabel}  health: ${k.remoteHealthUrl}`,
              `pendingDeploy: ${st.pendingCount}  lastDeployedCommit: ${st.lastDeployedCommit ?? "none"}`,
            ].join("\n"),
          );
        }
        const next = await deps.patchSettings({
          kanban: {
            ...(args.base_branch !== undefined ? { baseBranch: args.base_branch } : {}),
            ...(args.remote !== undefined ? { remote: args.remote } : {}),
            ...(args.upstream_remote !== undefined ? { upstreamRemote: args.upstream_remote } : {}),
            ...(args.upstream_url !== undefined ? { upstreamUrl: args.upstream_url } : {}),
            ...(args.upstream_branch !== undefined ? { upstreamBranch: args.upstream_branch } : {}),
            ...(args.push_on_merge !== undefined ? { pushOnMerge: args.push_on_merge } : {}),
            ...(args.ssh_host !== undefined ? { sshHost: args.ssh_host } : {}),
            ...(args.remote_app_path !== undefined ? { remoteAppPath: args.remote_app_path } : {}),
            ...(args.remote_backup_dir !== undefined ? { remoteBackupDir: args.remote_backup_dir } : {}),
            ...(args.remote_service_label !== undefined ? { remoteServiceLabel: args.remote_service_label } : {}),
            ...(args.remote_health_url !== undefined ? { remoteHealthUrl: args.remote_health_url } : {}),
            ...(args.probe_interval_sec !== undefined ? { probeIntervalSec: args.probe_interval_sec } : {}),
          },
        });
        return toolText(
          `Updated kanban settings: baseBranch=${next.kanban.baseBranch}, upstream=${next.kanban.upstreamRemote}/${next.kanban.upstreamBranch}, sshHost=${next.kanban.sshHost}, pushOnMerge=${next.kanban.pushOnMerge}.`,
        );
      } catch (err) {
        return toolError((err as Error).message);
      }
    },
  });
}
