<script setup lang="ts">
import LoadingSkeleton from "../../shared/components/LoadingSkeleton.vue";
import { pendingPageContext } from "./use-pending.ts";

const { transfers, loading, showTransfers, transfersLoading, moreTransfers, errors, read, loadTransfers, handleTransferClick, transferRows, busy } = pendingPageContext.use();
</script>
<template>
  <section v-if="showTransfers" class="pending-group-card" aria-labelledby="pending-transfers-title" :aria-busy="transfersLoading">
    <div class="pending-group-head">
      <div class="pending-group-head-left">
        <h3 id="pending-transfers-title">所有权移交</h3>
        <span class="pending-count-badge">{{ transfers.length }}</span>
      </div>
      <span class="pending-group-sub">移交生效前，团队原有所有者权限保持不变</span>
    </div>

    <div v-if="errors.transfers" class="pending-section-error" role="alert">
      <div class="pending-section-error-left">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M12 8v5M12 16h.01" /></svg>
        <span>{{ errors.transfers.message }}</span>
      </div>
      <button type="button" class="pending-btn" @click="errors.transfers.retry()">重试</button>
    </div>

    <LoadingSkeleton v-else-if="transfersLoading && !transfers.length" variant="pending-items" :rows="2" label="正在加载所有权移交…" />

    <div v-if="transfers.length" class="console-table-wrap pending-table" :class="{ 'is-scrollable': transfers.length > 10 }" tabindex="0" role="region" aria-label="待处理所有权移交">
      <table class="console-table">
        <thead><tr><th>团队</th><th>状态</th><th>有效期</th><th>操作</th></tr></thead>
        <tbody>
          <tr v-for="transfer in transferRows" :key="transfer.transferId" class="pending-item is-warn" :class="{ 'is-urgent': transfer.operation === 'accept' && transfer.expiry?.urgent }">
            <td><strong class="pending-item-text">{{ transfer.title }}</strong></td>
            <td><span :class="['pending-pill', transfer.operation === 'accept' ? 'is-warning' : 'is-neutral']">{{ transfer.operation === "accept" ? "待你接收" : "等待对方确认" }}</span></td>
            <td><template v-if="transfer.expiry"><span v-if="transfer.expiry.urgent && transfer.operation === 'accept'" class="pending-pill is-warning">即将过期</span>
              <small class="table-secondary">{{ transfer.expiry.remaining }}（{{ transfer.expiry.formatted }} 到期）</small></template><span v-else>—</span></td>
            <td>
              <button v-if="transfer.operation" type="button" class="pending-btn"
                :class="transfer.operation === 'accept' ? 'pending-primary' : 'pending-danger-soft'" :disabled="busy || transfersLoading"
                @click="handleTransferClick(transfer)">{{ transfer.operation === "accept" ? "接受移交" : "取消移交" }}</button>
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <div v-if="moreTransfers && !errors.transfers" class="pending-group-footer">
      <span>还有更多待处理的所有权移交</span>
      <button type="button" class="pending-btn" :disabled="busy || transfersLoading" @click="read('transfers', () => loadTransfers(true), loadTransfers)">
        {{ transfersLoading ? "正在加载…" : "加载更多移交" }}
      </button>
    </div>
  </section>
</template>
