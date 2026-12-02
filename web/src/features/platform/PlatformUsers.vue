<script setup lang="ts">
import { usePlatformUsers, type Props, type Events } from "./use-platform-users.ts";
import "./platform-primitives.css";
import LoadingSkeleton from "../../shared/components/LoadingSkeleton.vue";
const props = defineProps<Props>();
const emit = defineEmits<Events>();
const {
  capabilityCopy, canSetStatus, canEditEmail, canManagePermissions, usersLoading,
  permissionsLoading, permissionsReady, selected, grants, search, emailDraft, message, auditDialog,
  audit, reason, auditError, cards, grantedCount, auditTitle, auditDanger, select, load, refresh,
  openAudit, cancelAudit, confirmAudit, users, nextCursor, busy,
} = usePlatformUsers(props, emit);
</script>

<template>
  <section class="platform-users-page" data-console-layout="rail">
    <div class="pu-shell pm-shell">
      <aside class="pu-rail pm-rail" aria-label="平台用户目录">
        <div class="pu-rail-head pm-rail-head">
          <h1>用户与权限</h1>
          <span class="pu-pill pu-rail-count pm-pill pm-rail-count">{{ users.length }}{{ nextCursor ? "+" : "" }}</span>
          <button type="button" class="pu-button is-small pm-button" :disabled="usersLoading" @click="refresh">刷新</button>
        </div>

        <input v-model="search" type="search" class="pu-search" aria-label="搜索平台用户" placeholder="搜索昵称或邮箱…" />

        <div class="pu-list">
          <button
            v-for="user in users"
            :key="user.userId"
            type="button"
            class="pu-user-item pm-user-item"
            :aria-current="selected?.userId === user.userId ? 'true' : undefined"
            :disabled="busy"
            @click="selected?.userId !== user.userId && select(user)"
          >
            <span class="pu-avatar" aria-hidden="true">{{ user.displayName.slice(0, 1) || "U" }}</span>
            <span class="pu-user-copy">
              <span class="pu-user-top">
                <span class="pu-user-name pm-user-name">{{ user.displayName }}</span>
                <span class="pu-dot" :class="{ 'is-danger': user.status !== 'ACTIVE' }" :title="user.status === 'ACTIVE' ? '正常启用' : '已停用'" />
              </span>
              <span class="pu-user-meta pm-user-meta">{{ user.email ?? "未绑定邮箱" }}</span>
            </span>
          </button>
          <LoadingSkeleton v-if="usersLoading && !users.length" class="sk-directory" variant="list" :rows="4" label="正在读取用户…" />
          <p v-else-if="search.trim() && !users.length" class="pu-list-hint pm-list-hint">没有匹配的用户</p>
          <button v-if="nextCursor" class="pu-button is-small pm-button" type="button" :disabled="usersLoading" @click="load(true)">加载更多用户</button>
        </div>

        <div v-if="canSetStatus || canEditEmail || canManagePermissions" class="pu-rail-note pm-rail-note">
          <strong>审计要求</strong>
          停用或恢复账号、变更邮箱或调整平台权限时，弹窗将要求填写审计原因并写入平台审计日志。
        </div>
      </aside>

      <div class="pu-detail pm-detail">
        <div class="pu-detail-inner pm-detail-inner">
          <div v-if="message" class="pu-alert pm-alert" role="alert">
            <span>{{ message }}</span>
            <button type="button" class="pu-button is-small pm-button" :disabled="busy" @click="refresh">重试</button>
          </div>

          <template v-if="selected">
            <header class="pu-selected-head pm-selected-head">
              <div class="pu-selected-left pm-selected-left">
                <span class="pu-avatar is-lg" aria-hidden="true">{{ selected.displayName.slice(0, 1) || "U" }}</span>
                <div class="pu-selected-copy pm-selected-copy">
                  <div class="pu-selected-row pm-selected-row">
                    <h2>{{ selected.displayName }}</h2>
                    <span class="pu-pill pm-pill" :class="selected.status === 'ACTIVE' ? 'is-success' : 'is-danger'">
                      <i class="pu-pill-dot" aria-hidden="true"></i>
                      {{ selected.status === "ACTIVE" ? "正常启用" : "已停用" }}
                    </span>
                  </div>
                  <p class="pu-selected-meta pm-selected-meta">{{ selected.userId }}{{ selected.email ? " · " + selected.email : "" }}</p>
                </div>
              </div>
              <button
                v-if="canSetStatus"
                type="button"
                class="pu-button pu-head-action pm-button"
                :class="selected.status === 'ACTIVE' ? 'is-danger-soft' : 'is-primary'"
                :disabled="busy"
                @click="openAudit({ kind: 'status', user: selected!, disabling: selected!.status === 'ACTIVE' })"
              >
                {{ selected.status === "ACTIVE" ? "停用账号" : "恢复账号" }}
              </button>
            </header>

            <section v-if="canEditEmail" class="pu-card">
              <header class="pu-card-head">
                <h3>维护登录邮箱</h3>
                <p>修改后该用户在所有产品与设备上的登录会话都会立即失效，请先核实归属</p>
              </header>
              <form class="pu-email-form" @submit.prevent="emailDraft.trim() !== (selected.email ?? '') && openAudit({ kind: 'email', user: selected, email: emailDraft.trim() })">
                <label class="pu-field pu-email-field">
                  邮箱地址
                  <input v-model="emailDraft" type="email" required maxlength="254" :disabled="busy" />
                </label>
                <button type="submit" class="pu-button is-primary pm-button" :disabled="busy || emailDraft.trim() === (selected.email ?? '')">保存邮箱并撤销登录</button>
              </form>
            </section>

            <section v-if="canManagePermissions" class="pu-card pu-cap-section">
              <header class="pu-card-head">
                <h3>平台管理权限</h3>
                <p v-if="permissionsLoading"><span class="sk-bone" style="width: 220px; height: 12px" /></p>
                <p v-else-if="permissionsReady || grants.length">已授予 {{ grantedCount }} / {{ capabilities.length }} 项平台能力（与团队内角色相互独立）</p>
              </header>
              <div v-if="permissionsLoading" class="pu-cap-grid" aria-label="正在读取权限" aria-busy="true">
                <div v-for="card in cards" :key="card.capability" class="pu-cap-card">
                  <span class="pu-cap-info"><strong>{{ card.label }}</strong><span class="pu-cap-desc">{{ card.description }}</span></span>
                  <span class="sk-bone" style="width:44px;height:28px" />
                </div>
              </div>
              <div v-else-if="permissionsReady || grants.length" class="pu-cap-grid">
                <div
                  v-for="{ capability, grant, granted, label, description } in cards"
                  :key="capability" :data-capability="capability"
                  class="pu-cap-card"
                  :class="{ 'is-granted': granted }"
                >
                  <span class="pu-cap-info">
                    <strong>{{ label }}</strong>
                    <span class="pu-cap-desc">{{ description }}</span>
                  </span>
                  <button
                    type="button"
                    class="pu-button is-small pm-button"
                    :class="granted ? 'is-danger-soft' : 'is-primary'"
                    :disabled="busy || !permissionsReady"
                    @click="openAudit({ kind: 'permission', user: selected!, capability, grant })"
                  >
                    {{ granted ? "撤销" : "授予" }}
                  </button>
                </div>
              </div>
            </section>
          </template>

          <LoadingSkeleton v-else-if="(usersLoading || busy) && !message" variant="users-detail" label="正在读取用户详情…" />
          <p v-else-if="!usersLoading && !users.length && !message" class="pu-card pu-empty">暂无平台用户 <button v-if="search" class="pu-button pm-button" @click="search = ''">清除搜索</button><button v-else class="pu-button pm-button" @click="refresh">刷新</button></p>
        </div>
      </div>
    </div>

    <dialog ref="auditDialog" class="pu-dialog pm-dialog" aria-labelledby="pu-audit-title" @cancel.prevent="cancelAudit">
      <form v-if="audit" @submit.prevent="confirmAudit">
        <header class="pu-dialog-head pm-dialog-head">
          <h3 id="pu-audit-title">{{ auditTitle }}</h3>
          <button type="button" class="pu-dialog-close pm-dialog-close" aria-label="关闭" :disabled="busy" @click="cancelAudit">×</button>
        </header>
        <div class="pu-dialog-body pm-dialog-body">
          <p v-if="audit.kind === 'email'" class="pu-email-warning">
            将把 <strong>{{ audit.user.displayName }}</strong> 的邮箱改为 <strong>{{ audit.email }}</strong>，并撤销其所有在线会话。
          </p>
          <p v-else-if="audit.kind === 'permission'" class="pu-permission-target">
            {{ audit.user.displayName }} · <strong>{{ capabilityCopy[audit.capability]?.[0] }}</strong>
          </p>
          <label class="pu-field">
            审计原因（必填）
            <input
              v-model="reason"
              required
              autofocus
              maxlength="500"
              :disabled="busy"
              :placeholder="audit.kind === 'email' ? '例如：工单 #4021 核验企业邮箱变更' : '请说明本次操作原因'"
            />
          </label>
          <p v-if="auditError" class="pu-dialog-error pm-dialog-error" role="alert">{{ auditError }}</p>
        </div>
        <footer class="pu-dialog-foot pm-dialog-foot">
          <button type="button" class="pu-button pm-button" :disabled="busy" @click="cancelAudit">取消</button>
          <button type="submit" class="pu-button pm-button" :class="auditDanger ? 'is-danger' : 'is-primary'" :disabled="busy || !reason.trim()">
            {{ busy ? "正在提交…" : audit.kind === "email" ? "确认保存" : "确认" }}
          </button>
        </footer>
      </form>
    </dialog>
  </section>
</template>

<style src="./platform-users.css"></style>
