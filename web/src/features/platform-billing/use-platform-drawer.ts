import { nextTick, onBeforeUnmount, onMounted, ref } from "vue";

export interface DrawerOptions {
  confirmActive?: () => boolean;
  cancelConfirm?: () => void;
}

/** Shared floating dialog behavior: modal open, focus trap/restore and Escape handling. */
export function usePlatformDrawer(close: () => void, options: DrawerOptions = {}) {
  const dialog = ref<HTMLDialogElement>();
  const closeButton = ref<HTMLButtonElement>();
  let previousFocus: HTMLElement | null = null;

  onMounted(async () => {
    previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    await nextTick();
    dialog.value?.showModal();
    closeButton.value?.focus();
  });

  onBeforeUnmount(() => {
    dialog.value?.close();
    if (previousFocus?.isConnected) previousFocus.focus();
  });

  function trapTab(event: KeyboardEvent) {
    const stops = dialog.value?.querySelectorAll<HTMLElement>(
      "button:enabled,input:enabled,textarea:enabled,select:enabled,summary,a[href]",
    );
    if (!stops?.length) return;
    const first = stops[0]!;
    const last = stops[stops.length - 1]!;
    const active = document.activeElement;
    if (active === (event.shiftKey ? first : last)) {
      event.preventDefault();
      (event.shiftKey ? last : first).focus();
    }
  }

  function closeOutside(event: MouseEvent) {
    if (event.target !== dialog.value || !dialog.value) return;
    const rect = dialog.value.getBoundingClientRect();
    if (event.clientX < rect.left || event.clientX >= rect.right ||
      event.clientY < rect.top || event.clientY >= rect.bottom) close();
  }

  function cancel(event: Event) {
    event.preventDefault();
    if (options.confirmActive?.()) {
      options.cancelConfirm?.();
      return;
    }
    close();
  }

  return { dialog, closeButton, trapTab, closeOutside, cancel };
}
