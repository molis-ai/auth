<script setup lang="ts">
import { reactive, ref } from "vue";
import { useAccountContext } from "../../shared/api/account-context.ts";
import {
  isForbidden,
  isSessionError,
  platformBillingErrorMessage,
  saveStatements,
  ScopedWriteKey,
} from "./platform-billing-api.ts";
import { formatMonthLabel, statementCurrencyMark } from "./platform-billing-format.ts";
import type { OverviewProvider } from "./platform-billing-types.ts";
import {
  statementDraftRows,
  validateStatementRows,
  type StatementDraftRow,
  type StatementFieldErrors,
} from "./platform-billing-validate.ts";
import { usePlatformDrawer } from "./use-platform-drawer.ts";
import "./platform-billing.css";

const props = defineProps<{
  month: string;
  providers: readonly OverviewProvider[];
  refreshOverview: () => Promise<boolean>;
}>();
const emit = defineEmits<{
  close: [];
  notify: [message: string];
  expired: [error: unknown];
  forbidden: [];
}>();
const { client } = useAccountContext();

const rows = ref<StatementDraftRow[]>(statementDraftRows(props.providers));
const fieldErrors = reactive<Record<string, StatementFieldErrors>>({});
const formError = ref("");
const saving = ref(false);
const writeKey = new ScopedWriteKey();
const monthLabel = formatMonthLabel(props.month);

const { dialog, closeButton, trapTab, closeOutside, cancel } = usePlatformDrawer(
  () => emit("close"),
);

function clearRowErrors(provider: string) {
  delete fieldErrors[provider];
  formError.value = "";
}

function setFieldErrors(next: Record<string, StatementFieldErrors>) {
  for (const key of Object.keys(fieldErrors)) delete fieldErrors[key];
  for (const [key, value] of Object.entries(next)) fieldErrors[key] = value;
}

async function submit() {
  if (saving.value) return;
  formError.value = "";
  const result = validateStatementRows(rows.value);
  setFieldErrors(result.errors);
  if (result.form) {
    formError.value = result.form;
    return;
  }
  if (Object.keys(result.errors).length) {
    formError.value = "请检查标红的账单字段后再保存。";
    return;
  }
  saving.value = true;
  try {
    const payload = { month: props.month, statements: result.statements };
    await saveStatements(client, props.month, result.statements, writeKey.keyFor(payload));
    const refreshed = await props.refreshOverview();
    if (!refreshed) {
      formError.value = "月账单已保存，但总览刷新失败，请关闭后点击刷新重试。";
      return;
    }
    writeKey.clear();
    emit("notify", "月账单已保存");
    emit("close");
  } catch (cause) {
    if (isSessionError(cause)) {
      emit("expired", cause);
      return;
    }
    if (isForbidden(cause)) {
      emit("forbidden");
      return;
    }
    formError.value = platformBillingErrorMessage(cause);
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <Teleport to="body">
    <dialog
      ref="dialog"
      class="pb-drawer pb-drawer-statement"
      aria-labelledby="pb-statement-title"
      @keydown.tab="trapTab"
      @cancel="cancel"
      @click="closeOutside"
    >
      <header class="pb-drawer-head">
        <div class="pb-drawer-head-copy">
          <div class="pb-drawer-title-row">
            <h3 id="pb-statement-title">录入月账单</h3>
            <span class="pb-pill">{{ monthLabel }}</span>
          </div>
        </div>
        <button type="button" class="pb-drawer-close" aria-label="关闭月账单表单" ref="closeButton" @click="emit('close')">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
            <path d="M18 6 6 18M6 6l12 12" />
          </svg>
        </button>
      </header>

      <form class="pb-drawer-body pb-statement-form" @submit.prevent="submit">
        <p class="pb-drawer-note">
          按月录入各渠道折合人民币分（1 元 = 100 分）。当月所有有调用渠道均已录入时，成本来源切换为「月账单」；否则保持「暂估」。
        </p>

        <div v-if="rows.length === 0" class="pb-empty-state pb-compact">
          <div class="pb-empty-title">本月暂无可录入的渠道</div>
          <div class="pb-empty-desc">尚无调用记录或历史账单；产生 AI 调用后可在月中录入实际账单。</div>
        </div>

        <div v-else class="pb-statement-rows">
          <section
            v-for="(row, index) in rows"
            :key="row.provider"
            class="pb-statement-row"
            :data-provider="row.provider"
          >
            <header class="pb-statement-row-head">
              <strong class="pb-provider-name">{{ row.provider }}</strong>
              <span v-if="row.existing" class="pb-source-badge" data-source="STATEMENT">已录入</span>
              <span v-else class="pb-missing-badge">缺少月账单</span>
              <span
                v-if="statementCurrencyMark(rows[index]!.currency)"
                class="pb-currency-mark"
                :data-currency="rows[index]!.currency.trim()"
              >{{ statementCurrencyMark(rows[index]!.currency) }}</span>
            </header>
            <div class="pb-statement-fields">
              <label class="pb-field pb-field-amount">
                <span>折合人民币分（minor）</span>
                <input
                  v-model="rows[index]!.amount"
                  class="pb-input pb-amount-input"
                  type="text"
                  inputmode="numeric"
                  autocomplete="off"
                  :aria-label="row.provider + ' 折合人民币分'"
                  placeholder="例如 30000"
                  @input="clearRowErrors(row.provider)"
                />
                <small v-if="fieldErrors[row.provider]?.amount" class="pb-field-error" role="alert">
                  {{ fieldErrors[row.provider]!.amount }}
                </small>
              </label>
              <label class="pb-field pb-field-currency">
                <span>币种标注</span>
                <input
                  v-model="rows[index]!.currency"
                  class="pb-input pb-currency-input"
                  type="text"
                  maxlength="8"
                  autocomplete="off"
                  :aria-label="row.provider + ' 币种标注'"
                  placeholder="CNY"
                  @input="clearRowErrors(row.provider)"
                />
                <small v-if="fieldErrors[row.provider]?.currency" class="pb-field-error" role="alert">
                  {{ fieldErrors[row.provider]!.currency }}
                </small>
              </label>
              <label class="pb-field pb-field-note">
                <span>备注（选填，≤ 200 字节 UTF-8）</span>
                <input
                  v-model="rows[index]!.note"
                  class="pb-input pb-note-input"
                  type="text"
                  maxlength="200"
                  autocomplete="off"
                  :aria-label="row.provider + ' 备注'"
                  placeholder="账单备注或来源说明"
                  @input="clearRowErrors(row.provider)"
                />
                <small v-if="fieldErrors[row.provider]?.note" class="pb-field-error" role="alert">
                  {{ fieldErrors[row.provider]!.note }}
                </small>
              </label>
            </div>
          </section>
        </div>

        <p v-if="formError" class="pb-alert" role="alert">{{ formError }}</p>

        <footer class="pb-drawer-actions">
          <button type="button" class="pb-btn pb-cancel-statement" :disabled="saving" @click="emit('close')">取消</button>
          <button
            type="submit"
            class="pb-btn pb-btn-primary pb-save-statement"
            :disabled="saving || rows.length === 0"
          >{{ saving ? "正在保存…" : "保存月账单" }}</button>
        </footer>
      </form>
    </dialog>
  </Teleport>
</template>

<style src="./platform-billing.css"></style>
