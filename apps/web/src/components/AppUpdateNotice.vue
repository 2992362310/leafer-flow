<script setup lang="ts">
import { useAppUpdateNotice } from "../composables/useAppUpdateNotice";

const { release, visible, dismiss } = useAppUpdateNotice();
</script>

<template>
  <Transition name="update-notice">
    <aside
      v-if="visible"
      class="update-notice"
      role="status"
      aria-live="polite"
      aria-label="网站更新提醒"
    >
      <div class="update-notice__badge">更新</div>
      <div class="update-notice__body">
        <h2>{{ release.title }}</h2>
        <p>{{ release.summary }}</p>
        <ul>
          <li v-for="item in release.highlights" :key="item">{{ item }}</li>
        </ul>
      </div>
      <button type="button" class="update-notice__close" aria-label="关闭更新提醒" @click="dismiss">
        知道了
      </button>
    </aside>
  </Transition>
</template>

<style scoped>
.update-notice {
  position: fixed;
  z-index: 60;
  right: 1rem;
  bottom: 1rem;
  display: grid;
  grid-template-columns: auto 1fr auto;
  gap: 0.75rem;
  align-items: start;
  width: min(26rem, calc(100vw - 2rem));
  padding: 0.9rem 1rem;
  border: 1px solid color-mix(in oklab, var(--color-primary, #087b6b) 28%, var(--color-base-200, #e5e7eb));
  border-radius: 0.9rem;
  background: color-mix(in oklab, var(--color-base-100, #fff) 92%, transparent);
  box-shadow: 0 12px 32px rgba(15, 23, 42, 0.14);
  backdrop-filter: blur(10px);
  color: var(--color-base-content, #1f2937);
}

.update-notice__badge {
  margin-top: 0.15rem;
  padding: 0.15rem 0.45rem;
  border-radius: 999px;
  background: color-mix(in oklab, var(--color-primary, #087b6b) 16%, transparent);
  color: var(--color-primary, #087b6b);
  font-size: 0.7rem;
  font-weight: 700;
  letter-spacing: 0.04em;
}

.update-notice__body {
  min-width: 0;
}

.update-notice__body h2 {
  margin: 0;
  font-size: 0.92rem;
  font-weight: 700;
}

.update-notice__body p {
  margin: 0.3rem 0 0.45rem;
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

.update-notice__close {
  align-self: start;
  padding: 0.3rem 0.65rem;
  border: 0;
  border-radius: 0.55rem;
  background: var(--color-primary, #087b6b);
  color: #fff;
  font-size: 0.75rem;
  font-weight: 600;
  cursor: pointer;
}

.update-notice__close:hover {
  filter: brightness(1.05);
}

.update-notice-enter-active,
.update-notice-leave-active {
  transition: opacity 180ms ease, transform 180ms ease;
}

.update-notice-enter-from,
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
    grid-template-columns: auto 1fr;
  }

  .update-notice__close {
    grid-column: 1 / -1;
    justify-self: end;
  }
}
</style>
