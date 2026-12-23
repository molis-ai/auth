<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { AuthError, type AccountClient } from "../../shared/api/account-client.ts";
import { cursorCollection } from "../../shared/api/cursor-collection.ts";
import { accountErrorMessage } from "../../shared/api/errors.ts";
import { parseUnsignedDecimal } from "./billing-precision.ts";
import InfoTip from "../../shared/components/InfoTip.vue";
import LoadingSkeleton from "../../shared/components/LoadingSkeleton.vue";
import { roleLabel } from "../../shared/format/role-label.ts";
import type { BillingSeat } from "./billing-types.ts";
import { billingPanelContext } from "./use-billing-subject.ts";

type Member = { userId: string; displayName: string; email: string | null; role: string; status: string };
const props = defineProps<{ client: AccountClient; tenantId: string; membersPage?: { items: Member[]; nextCursor: string | null } }>();
const { seats, canReadOrders, canManage, loading, errors, saving, seatError, changeSeat, localTime } =
  billingPanelContext.use();
const directory = cursorCollection<Member>(props.client);
const { items: members, loading: membersLoading, nextCursor: moreMembers } = directory;
const memberError = ref("");
const memberId = ref("");
const dialog = ref<HTMLDialogElement>();
const pending = ref<BillingSeat>();

const memberById = computed(() => new Map(members.value.map(member => [member.userId, member])));
const availableMembers = computed(() => {
  const assigned = new Set(seats.value?.items.map(seat => seat.userId));
  return members.value.filter(member => member.status === "ACTIVE" && !assigned.has(member.userId));
});
const seatLimit = computed(() => parseUnsignedDecimal(seats.value?.seatLimit));
const full = computed(() => {
  const limit = seatLimit.value;
  return limit !== null && seats.value !== undefined && BigInt(seats.value.usedSeats) >= limit;
});
const canAssign = computed(() => canManage.value && seats.value?.subscriptionActive &&
  seatLimit.value !== null && !full.value);

async function loadMembers(append = false, fromTeam = false) {
  if (!canManage.value || membersLoading.value) return;
  memberError.value = "";
  try {
    if (append) await directory.more();
    else await directory.first("/tenants/" + encodeURIComponent(props.tenantId) + "/members", 10, { initialPage: fromTeam ? props.membersPage : undefined });
  } catch (error) {
    if (canManage.value && !(error instanceof AuthError && error.code === "CANCELLED")) {
      memberError.value = accountErrorMessage(error);
    }
  }
}

watch(canManage, allowed => {
  if (allowed) void loadMembers(false, true);
  else {
    directory.clear();
    memberId.value = "";
    dialog.value?.close();
    pending.value = undefined;
  }
}, { immediate: true });
onBeforeUnmount(() => directory.clear());

function maskedEmail(email: string | null) {
  if (!email) return "";
  const domain = email.split("@").at(-1);
  return domain ? " · ***@" + domain : "";
}

function shortId(id: string) {
  return id.length > 14 ? id.slice(0, 8) + "…" + id.slice(-4) : id;
}

function memberName(id: string) {
  return memberById.value.get(id)?.displayName || shortId(id);
}

async function assign() {
  if (!canAssign.value || !availableMembers.value.some(member => member.userId === memberId.value)) return;
  if (await changeSeat("assign", memberId.value)) memberId.value = "";
}

function confirmRevoke(seat: BillingSeat) {
  if (!canManage.value || saving.value) return;
  pending.value = seat;
  dialog.value?.showModal();
}

async function revoke() {
  const seat = pending.value;
  if (!seat) return;
  dialog.value?.close();
  pending.value = undefined;
  await changeSeat("revoke", seat.userId);
}
</script>

<template>
  <section class="billing-card billing-seats" aria-label="团队席位">
    <div class="billing-card-head">
      <h3 class="billing-label-with-tip">
        团队席位
        <InfoTip
          align="start"
          label="什么是团队席位"
          text="有席位的成员可以使用套餐包含的团队云同步和共享积分。成员离队后，席位会自动回收，可重新分配。"
        />
      </h3>
      <span v-if="seats && canReadOrders" class="billing-pill is-neutral">
        已分配 {{ seats.usedSeats }}{{ seats.seatLimit === null ? "" : " / " + seats.seatLimit }} 席位
      </span>
    </div>
    <p v-if="seatError" class="billing-issue" role="alert">{{ seatError }}</p>
    <LoadingSkeleton v-if="loading.has('seats') && !seats" variant="billing-history" :rows="2" label="正在读取席位…" />
    <div v-else-if="errors.seats" class="billing-issue" role="alert">
      <span>{{ errors.seats.message }}</span>
      <button type="button" @click="errors.seats.retry">重试席位</button>
    </div>
    <template v-if="seats">
      <p v-if="!canReadOrders" class="billing-card-sub">
        {{ seats.subscriptionActive && seats.mySeatAssigned
          ? "你已获得团队席位，可使用套餐包含的资源。"
          : "你暂未获得可使用的团队席位，请联系团队所有者或管理员。" }}
      </p>
      <template v-else>
        <p v-if="canManage && (!seats.subscriptionActive || seats.seatLimit === null)" class="billing-card-sub">
          开通含席位的团队套餐后可分配席位。
        </p>
        <p v-else-if="canManage && full" class="billing-card-sub">当前席位已满。</p>

        <form v-if="canAssign" class="billing-seat-form" @submit.prevent="assign">
          <label class="billing-plan-select">
            <span>团队成员</span>
            <select v-model="memberId" :disabled="membersLoading || saving">
              <option value="" disabled>{{ membersLoading ? "正在读取成员…" : "选择未分配席位的成员" }}</option>
              <option v-for="member in availableMembers" :key="member.userId" :value="member.userId">
                {{ member.displayName }}{{ maskedEmail(member.email) }} · {{ roleLabel(member.role) }}
              </option>
            </select>
          </label>
          <button class="billing-primary is-team" type="submit" :disabled="!memberId || saving || loading.has('seats')">分配席位</button>
        </form>

        <div v-if="memberError" class="billing-issue" role="alert">
          <span>{{ memberError }}</span>
          <button type="button" @click="loadMembers()">重试团队成员</button>
        </div>
        <button v-else-if="canManage && moreMembers" class="billing-refresh" type="button" :disabled="membersLoading"
          @click="loadMembers(true)">加载更多成员</button>

        <div v-if="seats.items.length" class="console-table-wrap billing-seat-list" :class="{ 'is-scrollable': seats.items.length > 8 }" tabindex="0" role="region" aria-label="已分配的团队席位">
          <table class="console-table">
            <thead><tr><th>成员</th><th>账号</th><th>分配时间</th><th v-if="canManage">操作</th></tr></thead>
            <tbody>
              <tr v-for="seat in seats.items" :key="seat.seatId" class="billing-seat-row">
                <td><strong>{{ memberName(seat.userId) }}</strong></td>
                <td>{{ memberById.get(seat.userId)?.email ?? "—" }}</td>
                <td><time class="billing-seat-time" :title="localTime(seat.assignedAt)" :datetime="new Date(seat.assignedAt).toISOString()">{{ localTime(seat.assignedAt).split("（", 1)[0] }}</time></td>
                <td v-if="canManage">
                  <button class="billing-action-danger" type="button" :disabled="saving"
                    :aria-label="'回收 ' + memberName(seat.userId) + ' 的席位'" @click="confirmRevoke(seat)">回收</button>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <p v-else class="billing-card-sub">暂无已分配席位。</p>
      </template>
    </template>

    <dialog ref="dialog" class="billing-dialog" aria-label="回收团队席位" @close="pending = undefined">
      <form v-if="pending" class="billing-seat-confirm" @submit.prevent="revoke">
        <h3>回收团队席位</h3>
        <p>回收 {{ memberName(pending.userId) }} 的席位后，该成员将无法发起新的共享积分消耗。</p>
        <div class="billing-seat-form">
          <button type="button" class="billing-refresh" @click="dialog?.close()">取消</button>
          <button type="submit" class="billing-action-danger">确认回收</button>
        </div>
      </form>
    </dialog>
  </section>
</template>
