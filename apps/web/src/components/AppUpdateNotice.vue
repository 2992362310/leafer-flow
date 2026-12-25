<script setup lang="ts">
import { useAppUpdateNotice } from "../composables/useAppUpdateNotice";

const {
  release,
  releaseVisible,
  updateAvailable,
  updateDismissed,
  visible,
  dismiss,
  postponeUpdate,
  reload,
} = useAppUpdateNotice();
</script>

<template>
  <Transition name="update-notice">
    <aside
      v-if="visible && updateAvailable && !updateDismissed"
      class="update-notice"
      role="status"
      aria-live="polite"
      aria-label="发现新版本"
    >
      <div class="update-notice__header">
        <div class="update-notice__badge">新版本</div>
        <h2>检测到新版本已发布</h2>
      </div>
      <div class="update-notice__body">
        <p>刷新页面即可使用最新功能；当前未保存的画布内容会先自动恢复。</p>
      </div>
      <div class="update-notice__actions">
        <button type="button" class="update-notice__postpone" @click="postponeUpdate">稍后</button>
        <button type="button" class="update-notice__close" @click="reload">立即刷新</button>
      </div>
    </aside>
    <aside
      v-else-if="visible && releaseVisible"
      class="update-notice"
      role="status"
      aria-live="polite"
      aria-label="网站更新提醒"
    >
      <div class="update-notice__header">
        <div class="update-notice__badge">更新</div>
        <h2>{{ release.title }}</h2>
      </div>
      <div class="update-notice__body">
        <p>{{ release.summary }}</p>
        <ul>
          <li v-for="item in release.highlights" :key="item">{{ item }}</li>
        </ul>
      </div>
      <div class="update-notice__actions">
        <button type="button" class="update-notice__close" aria-label="关闭更新提醒" @click="dismiss">
          知道了
        </button>
      </div>
    </aside>
  </Transition>
</template>

<style scoped>
.update-notice {
  position: fixed;
  z-index: 60;
  right: 1rem;
  bottom: 1rem;
  display: flex;
  flex-direction: column;
  width: min(26rem, calc(100vw - 2rem));
  max-height: calc(100vh - 2rem);
  padding: 0.85rem 1rem 0.75rem;
  border: 1px solid color-mix(in oklab, var(--color-primary, #087b6b) 28%, var(--color-base-200, #e5e7eb));
  border-radius: 0.9rem;
  background: color-mix(in oklab, var(--color-base-100, #fff) 92%, transparent);
  box-shadow: 0 12px 32px rgba(15, 23, 42, 0.14);
  backdrop-filter: blur(10px);
  color: var(--color-base-content, #1f2937);
}

.update-notice__header {
  display: flex;
  flex: none;
  align-items: center;
  gap: 0.5rem;
  padding-bottom: 0.45rem;
}

.update-notice__badge {
  flex: none;
  padding: 0.15rem 0.45rem;
  border-radius: 999px;
  background: color-mix(in oklab, var(--color-primary, #087b6b) 16%, transparent);
  color: var(--color-primary, #087b6b);
  font-size: 0.7rem;
  font-weight: 700;
  letter-spacing: 0.04em;
}

.update-notice__header h2 {
  margin: 0;
  min-width: 0;
  font-size: 0.92rem;
  font-weight: 700;
}

.update-notice__body {
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-width: thin;
  scrollbar-color: var(--color-base-300, #d1d5db) transparent;
  padding-right: 0.25rem;
}

.update-notice__body::-webkit-scrollbar {
  width: 6px;
}

.update-notice__body::-webkit-scrollbar-track {
  background: transparent;
}

.update-notice__body::-webkit-scrollbar-thumb {
  border-radius: 999px;
  background: var(--color-base-300, #d1d5db);
}

.update-notice__body::-webkit-scrollbar-thumb:hover {
  background: color-mix(in oklab, var(--color-base-content, #1f2937) 30%, transparent);
}

.update-notice__body p {
  margin: 0 0 0.45rem;
  color: color-mix(in oklab, var(--color-base-content, #1f2937) 72%, transparent);
  font-size: 0.78rem;
  line-height: 1.5;
}

.update-notice__body ul {
  margin: 0;
  padding-left: 1rem;
  color: color-mix(in oklab, var(--color-base-content, #1f2937) 78%, transparent);
  font-size: 0.75rem;
  line-height: 1.55;
}

.update-notice__actions {
  display: flex;
  flex: none;
  justify-content: flex-end;
  align-items: center;
  gap: 0.5rem;
  margin-top: 0.45rem;
  padding-top: 0.65rem;
  border-top: 1px solid color-mix(in oklab, var(--color-base-content, #1f2937) 10%, transparent);
}

.update-notice__close {
  padding: 0.3rem 0.65rem;
  border: 0;
  border-radius: 0.55rem;
  background: var(--color-primary, #087b6b);
  color: #fff;
  font-size: 0.75rem;
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
}

.update-notice__close:hover {
  filter: brightness(1.05);
}

.update-notice__postpone {
  padding: 0.3rem 0.65rem;
  border: 0;
  border-radius: 0.55rem;
  background: transparent;
  color: color-mix(in oklab, var(--color-base-content, #1f2937) 65%, transparent);
  font-size: 0.75rem;
  cursor: pointer;
  white-space: nowrap;
}

.update-notice-leave-active {
  transition: opacity 180ms ease, transform 180ms ease;
}

.update-notice-leave-to {
  opacity: 0;
  transform: translateY(8px);
}

@media (max-width: 640px) {
  .update-notice {
    right: 0.75rem;
    left: 0.75rem;
    bottom: 0.75rem;
    width: auto;
    max-height: calc(100vh - 1.5rem);
  }
}
</style>
