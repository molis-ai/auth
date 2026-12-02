import { onBeforeUnmount, ref, type Ref } from "vue";
import { AuthError } from "../../shared/api/account-client.ts";
import { accountErrorMessage } from "../../shared/api/errors.ts";

export function usePlatformTask(expired: (error: unknown) => void, message = ref(""), busy: Ref<boolean> = ref(false)) {
  let mounted = true;
  onBeforeUnmount(() => { mounted = false; });

  function ignore(error: unknown) {
    return !mounted || (error instanceof AuthError && error.code === "CANCELLED");
  }

  function reportError(error: unknown, target = message) {
    if (ignore(error)) return;
    target.value = accountErrorMessage(error);
    expired(error);
  }

  async function run(task: () => Promise<void>, target = message) {
    if (busy.value) return;
    busy.value = true;
    target.value = "";
    try {
      await task();
    } catch (error) {
      reportError(error, target);
    } finally {
      if (mounted) busy.value = false;
    }
  }

  return { active: () => mounted, ignore, busy, run, reportError };
}
