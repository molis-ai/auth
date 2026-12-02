import { defineAsyncComponent, defineComponent, h, shallowRef, type AsyncComponentLoader, type Component } from "vue";

import { reportBrowserError } from "../telemetry.ts";
import type { SkeletonVariant } from "./LoadingSkeleton.vue";

export const LoadingSkeleton = defineAsyncComponent(() => import("./LoadingSkeleton.vue"));

export interface LazyComponentOptions {
  variant?: SkeletonVariant;
  page?: () => string;
  hasSubject?: () => boolean;
  label?: string;
  rows?: number;
  roleColumns?: number;
  policyToolbar?: boolean;
  delay?: number;
  silent?: boolean;
}

export function lazyComponent<T extends Component>(
  loader: AsyncComponentLoader<T>,
  options: LazyComponentOptions = {},
) {
  const retryLoad = shallowRef<() => void>();
  const status = defineComponent({
    setup: () => () => {
      if (retryLoad.value) {
        return h("div", { class: "lazy-load-error", role: "alert" }, [
          h("p", "页面内容加载失败。"),
          h("button", { type: "button", onClick: () => retryLoad.value?.() }, "重试"),
        ]);
      }
      if (options.silent) return null;
      return h(LoadingSkeleton, {
        variant: options.variant ?? "profile",
        page: options.page?.(),
        hasSubject: options.hasSubject?.(),
        label: options.label ?? "正在加载…",
        rows: options.rows,
        roleColumns: options.roleColumns,
        policyToolbar: options.policyToolbar,
      });
    },
  });
  return defineAsyncComponent({
    loader,
    loadingComponent: status,
    delay: options.delay ?? 0,
    onError: (error, retry) => {
      reportBrowserError("chunk_load", error);
      retryLoad.value = () => {
        retryLoad.value = undefined;
        retry();
      };
    },
  });
}
