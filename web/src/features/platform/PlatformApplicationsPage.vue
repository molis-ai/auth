<script setup lang="ts">
import { usePlatformApplications, type Props } from "./use-platform-applications.ts";
import "./platform-primitives.css";
import { lazyComponent } from "../../shared/components/lazy-component.ts";
import LoadingSkeleton from "../../shared/components/LoadingSkeleton.vue";
const PlatformClients = lazyComponent(() => import("./PlatformClients.vue"), { variant: "clients", rows: 3 });
const props = defineProps<Props>();
const {
  applicationSearch, directory, applications, loading, message, status, selectedApplication,
  createApplicationDialog, createApplicationError, platformClients, newApplicationName, can, load,
  openApplication, incrementClientCount, openCreateApplication, closeCreateApplication,
  createApplication, editApplication, appName, appStatus, expireWithToast,
} = usePlatformApplications(props);
</script>

<template>
  <section class="applications-page" data-console-layout="rail" data-console-flush>
    <div class="applications-layout pm-shell">
      <aside class="applications-rail pm-rail" aria-label="应用列表">
        <div class="apps-rail-head pm-rail-head">
          <h1>应用管理</h1>
          <span class="apps-rail-count pm-rail-count">{{ applications.length }}{{ directory.nextCursor.value ? "+" : "" }}</span>
          <button type="button" class="app-button is-small pm-button" :disabled="loading" @click="load()">刷新</button>
        </div>
        <input v-model="applicationSearch" class="app-search" type="search" aria-label="搜索应用" placeholder="搜索应用…" />
        <select v-model="status" class="app-search" aria-label="筛选应用状态">
          <option value="">全部状态</option><option value="ACTIVE">正常</option><option value="DISABLED">已停用</option>
        </select>
        <button v-if="can('APPLICATION_WRITE')" type="button" class="app-create-trigger" :disabled="busy" @click="openCreateApplication">
          ＋ 创建应用
        </button>
        <div class="apps-rail-list">
          <button
            v-for="application in applications"
            :key="application.applicationId"
            type="button"
            class="app-rail-item pm-user-item"
            :aria-current="selectedApplication?.applicationId === application.applicationId ? 'true' : undefined"
            :disabled="busy"
            @click="openApplication(application)"
          >
            <span class="app-avatar-sm" aria-hidden="true">{{ application.name.slice(0, 1) }}</span>
            <span class="app-rail-body">
              <span class="app-rail-top">
                <span class="app-rail-name pm-user-name">{{ application.name }}</span>
                <span class="app-dot" :class="{ 'is-on': application.status === 'ACTIVE' }" aria-hidden="true" />
              </span>
              <span class="app-rail-sub pm-user-meta">
                {{ can('CLIENT_READ') && application.clientCount !== undefined
                  ? application.clientCount + ' 个客户端'
                  : application.status === 'ACTIVE' ? '正常' : '已停用' }}
              </span>
            </span>
          </button>
          <button v-if="directory.nextCursor.value" class="app-button is-small pm-button" :disabled="loading" @click="load(true)">加载更多应用</button>
          <LoadingSkeleton v-if="loading && !applications.length" class="sk-directory" variant="list" :rows="3" label="正在读取应用…" />
          <p v-else-if="applicationSearch.trim() && !applications.length" class="app-list-hint pm-list-hint">没有匹配的应用</p>
        </div>
      </aside>

      <div class="applications-detail pm-detail">
        <p v-if="message" class="pm-alert" role="alert">{{ message }} <button class="app-button pm-button" @click="load()">重试</button></p>
        <div v-if="!selectedApplication && loading" class="applications-detail-inner pm-detail-inner">
          <LoadingSkeleton variant="applications-detail" label="正在读取应用详情…" />
        </div>
        <p v-else-if="!selectedApplication && !message" class="pm-empty">暂无可管理的应用 <button v-if="can('APPLICATION_WRITE')" class="app-button pm-button" @click="openCreateApplication">创建应用</button></p>
        <div v-if="selectedApplication" class="applications-detail-inner pm-detail-inner">
          <header class="app-page-head pm-selected-head">
            <div class="app-head-left pm-selected-left">
              <span class="app-avatar-lg" aria-hidden="true">{{ selectedApplication.name.slice(0, 1) }}</span>
              <div class="app-head-copy pm-selected-copy">
                <div class="app-head-row pm-selected-row">
                  <h2>{{ selectedApplication.name }}</h2>
                  <span class="app-status-pill pm-pill" :class="selectedApplication.status === 'ACTIVE' ? 'is-active' : 'is-disabled'">
                    <i class="app-status-dot" aria-hidden="true"></i>{{ selectedApplication.status === "ACTIVE" ? "正常" : "已停用" }}
                  </span>
                </div>
                <p class="app-head-meta pm-selected-meta">
                  {{ selectedApplication.applicationId }}<template v-if="can('CLIENT_READ') && selectedApplication.clientCount !== undefined">
                    · {{ selectedApplication.clientCount }} 个已登记客户端
                  </template>
                </p>
              </div>
            </div>
            <button
              v-if="can('CLIENT_WRITE')"
              type="button"
              class="app-button is-primary pm-button"
              :disabled="busy || !platformClients || platformClients.busy"
              @click="platformClients?.openCreate()"
            >
              ＋ 登记登录客户端
            </button>
          </header>

          <section v-if="can('APPLICATION_WRITE')" class="app-settings-card">
            <div class="app-card-head"><h3>应用基础设置</h3></div>
            <form class="app-edit-card" @submit.prevent="editApplication">
              <label class="app-field app-name-field">
                应用名称
                <input v-model="appName" :disabled="busy" required maxlength="80" />
              </label>
              <label class="app-field app-status-field">
                状态
                <select v-model="appStatus" :disabled="busy" aria-label="应用状态">
                  <option value="ACTIVE">正常</option>
                  <option value="DISABLED">已停用</option>
                </select>
              </label>
              <button type="submit" class="app-button is-primary pm-button" :disabled="busy || !appName.trim() || (appName.trim() === selectedApplication.name && appStatus === selectedApplication.status)">保存应用</button>
            </form>
          </section>

          <PlatformClients
            v-if="can('CLIENT_READ') || can('CLIENT_WRITE')"
            :key="selectedApplication.applicationId"
            ref="platformClients"
            :application-id="selectedApplication.applicationId"
            :capabilities="capabilities"
            :total="selectedApplication.clientCount" @created="incrementClientCount"
            @expired="expireWithToast"
          />
        </div>
      </div>
    </div>

    <dialog
      v-if="can('APPLICATION_WRITE')"
      ref="createApplicationDialog"
      class="app-operation-dialog app-create-dialog pm-dialog"
      aria-labelledby="app-create-title"
      @cancel.prevent="closeCreateApplication"
    >
      <form @submit.prevent="createApplication">
        <header class="app-dialog-head pm-dialog-head">
          <h3 id="app-create-title">创建应用</h3>
          <button type="button" class="app-dialog-close pm-dialog-close" aria-label="关闭" :disabled="busy" @click="closeCreateApplication">×</button>
        </header>
        <div class="app-dialog-body pm-dialog-body">
          <label class="app-field">
            应用名称
            <input v-model="newApplicationName" :disabled="busy" required autofocus maxlength="80" placeholder="例如：Molis Studio" />
          </label>
          <p v-if="createApplicationError" class="app-dialog-error pm-dialog-error" role="alert">{{ createApplicationError }}</p>
        </div>
        <footer class="app-dialog-foot pm-dialog-foot">
          <button type="button" class="app-button pm-button" :disabled="busy" @click="closeCreateApplication">取消</button>
          <button type="submit" class="app-button is-primary pm-button" :disabled="busy || !newApplicationName.trim()">创建</button>
        </footer>
      </form>
    </dialog>
  </section>
</template>

<style src="./applications-page.css"></style>
