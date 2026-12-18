<script setup lang="ts">
import { computed, ref } from "vue";
import PanelShell from "./PanelShell.vue";
import {
  getFreehandSmoothness,
  getSnapEnabled,
  setFreehandSmoothness,
  setSnapEnabled,
} from "@leafer-flow/core/core/drawing-settings";

const initialPosition = { x: Math.max(window.innerWidth - 340, 24), y: 120 };

/** Local ticks so UI re-renders after mutating module-level settings. */
const tick = ref(0);
function bump() {
  tick.value += 1;
}

const smoothness = computed(() => {
  void tick.value;
  return getFreehandSmoothness();
});
const snapEnabled = computed(() => {
  void tick.value;
  return getSnapEnabled();
});

function updateSmoothness(value: number) {
  setFreehandSmoothness(value);
  bump();
}

function updateSnap(value: boolean) {
  setSnapEnabled(value);
  bump();
}
</script>

<template>
  <PanelShell panel-id="drawing-settings" title="绘图设置" icon="settings"
    :sizing="{ flyoutWidth: 288, floatMaxHeight: 'min(60vh, 24rem)', snapHeight: 320 }"
    :initial-position="initialPosition">
    <div class="space-y-3 p-3">
      <section>
        <div class="mb-1.5 flex items-center justify-between text-[11px] font-semibold tracking-wide text-base-content/55">
          <span>自由绘制平滑度</span>
          <span class="tabular-nums">{{ smoothness.toFixed(1) }}</span>
        </div>
        <input type="range" min="0.5" max="4" step="0.5" :value="smoothness" class="range range-xs"
          @input="updateSmoothness(Number(($event.target as HTMLInputElement).value))" />
      </section>

      <section>
        <div class="mb-1.5 text-[11px] font-semibold tracking-wide text-base-content/55">吸附</div>
        <div class="join w-full">
          <button class="btn btn-xs join-item flex-1" :class="{ 'btn-primary': snapEnabled }" @click="updateSnap(true)">
            开启吸附
          </button>
          <button class="btn btn-xs join-item flex-1" :class="{ 'btn-primary': !snapEnabled }" @click="updateSnap(false)">
            关闭吸附
          </button>
        </div>
      </section>
    </div>
  </PanelShell>
</template>
