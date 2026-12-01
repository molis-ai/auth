<script setup lang="ts">
import LoadingSkeleton from "../../shared/components/LoadingSkeleton.vue";
import { pendingPageContext } from "./use-pending.ts";

const { invitations, loading, showInvitations, invitationsLoading, moreInvitations, errors, read, refreshInvitations, received, updateInvitation, invitationRows, busy } = pendingPageContext.use();
</script>
<template>
  <section v-if="showInvitations" class="pending-group-card" aria-labelledby="pending-invitations-title" :aria-busy="invitationsLoading">
    <div class="pending-group-head">
      <div class="pending-group-head-left">
        <h3 id="pending-invitations-title">团队邀请</h3>
        <span class="pending-count-badge">{{ invitations.length }}</span>
      </div>
      <span class="pending-group-sub">接受后将自动出现在「我的团队」中</span>
    </div>

    <div v-if="errors.invitations" class="pending-section-error" role="alert">
      <div class="pending-section-error-left">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M12 8v5M12 16h.01" /></svg>
        <span>{{ errors.invitations.message }}</span>
      </div>
      <button type="button" class="pending-btn" @click="errors.invitations.retry()">重试</button>
    </div>

    <LoadingSkeleton v-else-if="invitationsLoading && !invitations.length" variant="pending-items" :rows="2" label="正在加载邀请…" />

    <div v-if="invitations.length" class="console-table-wrap pending-table" :class="{ 'is-scrollable': invitations.length > 10 }" tabindex="0" role="region" aria-label="待处理团队邀请">
      <table class="console-table">
        <thead><tr><th>团队</th><th>匹配方式</th><th>有效期</th><th>操作</th></tr></thead>
        <tbody>
          <tr v-for="invitation in invitationRows" :key="invitation.invitationId" class="pending-item is-info" :class="{ 'is-urgent': invitation.expiry?.urgent }">
            <td><strong class="pending-item-text">团队加入邀请</strong></td>
            <td><span class="pending-meta-code">{{ invitation.targetSummary }}</span></td>
            <td><template v-if="invitation.expiry"><span v-if="invitation.expiry.urgent" class="pending-pill is-warning">即将过期</span>
              <small class="table-secondary">{{ invitation.expiry.remaining }}（{{ invitation.expiry.formatted }} 到期）</small></template><span v-else>—</span></td>
            <td>
              <div class="pending-item-actions">
                <button type="button" class="pending-btn" :disabled="busy" @click="updateInvitation(invitation, 'decline')">拒绝</button>
                <button type="button" class="pending-btn pending-primary" :disabled="busy" @click="updateInvitation(invitation, 'accept')">接受</button>
              </div>
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <div v-if="moreInvitations && !errors.invitations" class="pending-group-footer">
      <span>还有更多待处理的团队邀请</span>
      <button type="button" class="pending-btn" :disabled="busy || invitationsLoading" @click="read('invitations', received.more, refreshInvitations)">
        {{ invitationsLoading ? "正在加载…" : "加载更多邀请" }}
      </button>
    </div>
  </section>
</template>
