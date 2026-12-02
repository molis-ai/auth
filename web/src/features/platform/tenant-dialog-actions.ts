import type { useAccountContext } from "../../shared/api/account-context.ts";
import type { usePlatformTask } from "./use-platform-task.ts";
import type { PlatformTenant } from "./platform-tenants.ts";

export type TenantDialogActions = Pick<ReturnType<typeof usePlatformTask>, "active" | "busy" | "run"> & {
  submitWrite: ReturnType<typeof useAccountContext>["submitWrite"];
  committed: (team: PlatformTenant) => void;
  refresh: (team: PlatformTenant, created: boolean) => Promise<void>;
};
