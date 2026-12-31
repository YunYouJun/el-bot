<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import HeroSignalStage from './HeroSignalStage.vue'
import MacosConsoleStage from './MacosConsoleStage.vue'
import OfficialApiStage from './OfficialApiStage.vue'
import ScenarioTheater from './ScenarioTheater.vue'

const rootEl = ref<HTMLElement>()
let observer: IntersectionObserver | undefined

function updateScrolled() {
  document.documentElement.toggleAttribute('data-el-scrolled', window.scrollY > 12)
}

onMounted(() => {
  updateScrolled()
  window.addEventListener('scroll', updateScrolled, { passive: true })
  if (!rootEl.value || window.matchMedia('(prefers-reduced-motion: reduce)').matches || !('IntersectionObserver' in window))
    return
  const targets = rootEl.value.querySelectorAll<HTMLElement>('.el-reveal')
  observer = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (entry.isIntersecting) {
        entry.target.classList.add('is-revealed')
        observer?.unobserve(entry.target)
      }
    }
  }, { threshold: 0.12 })
  targets.forEach(el => observer?.observe(el))
})

onBeforeUnmount(() => {
  window.removeEventListener('scroll', updateScrolled)
  document.documentElement.removeAttribute('data-el-scrolled')
  observer?.disconnect()
})
</script>

<template>
  <div ref="rootEl" class="el-home">
    <HeroSignalStage />
    <div class="el-reveal">
      <ScenarioTheater />
    </div>
    <div class="el-reveal">
      <MacosConsoleStage />
    </div>
    <div class="el-reveal">
      <OfficialApiStage />
    </div>
  </div>
</template>

<style>
.el-home {
  --el-canvas: #ffffff;
  --el-canvas-top: #f2f7fe;
  --el-canvas-alt: #f5f9ff;
  --el-hero-glow: rgba(10, 132, 255, 0.14);
  --el-surface-elevated: rgba(255, 255, 255, 0.92);
  --el-surface-subtle: #edf4fc;
  --el-hairline: rgba(11, 22, 40, 0.1);
  --el-hairline-strong: rgba(11, 22, 40, 0.2);
  --el-ink: #0b1628;
  --el-muted: #435670;
  --el-accent: #0a84ff;
  --el-on-accent: #ffffff;
  --el-accent-text: #0066cc;
  --el-accent-soft: rgba(10, 132, 255, 0.11);
  --el-ok: #137a47;
  --el-warn: #b45309;
  --el-warn-soft: rgba(245, 158, 11, 0.12);
  --el-terminal-bg: #0c1726;
  --el-terminal-text: #e9f2ff;
  --el-h2: clamp(1.65rem, 2.8vw, 2.25rem);
  --el-body: 1rem;
  --el-sm: 0.875rem;

  color: var(--el-ink);
  background: var(--el-canvas);
}

.dark .el-home {
  --el-canvas: #08111f;
  --el-canvas-top: #050b16;
  --el-canvas-alt: #0b1628;
  --el-hero-glow: rgba(56, 189, 248, 0.16);
  --el-surface-elevated: rgba(13, 25, 44, 0.88);
  --el-surface-subtle: #11213a;
  --el-hairline: rgba(148, 187, 233, 0.14);
  --el-hairline-strong: rgba(148, 187, 233, 0.26);
  --el-ink: #eef5fc;
  --el-muted: #9eb5cf;
  --el-accent: #58b4ff;
  --el-on-accent: #06101e;
  --el-accent-text: #7cc4ff;
  --el-accent-soft: rgba(88, 180, 255, 0.16);
  --el-ok: #4ade80;
  --el-warn: #fbbf24;
  --el-warn-soft: rgba(251, 191, 36, 0.14);
  --el-terminal-bg: #040912;
  --el-terminal-text: #e9f2ff;
}

.el-section {
  padding: 80px 24px;
}

.el-container {
  max-width: 1120px;
  margin: 0 auto;
}

.el-btn-primary {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 12px 26px;
  border-radius: 999px;
  background: var(--el-accent);
  color: var(--el-on-accent);
  font-size: var(--el-body);
  font-weight: 600;
  text-decoration: none;
  transition: transform 180ms cubic-bezier(0.22, 1, 0.36, 1), background-color 180ms cubic-bezier(0.22, 1, 0.36, 1);
}

.el-btn-primary:hover {
  background: color-mix(in srgb, var(--el-accent) 88%, #000000);
  transform: translateY(-1px);
  color: var(--el-on-accent);
}

.el-btn-primary:focus-visible {
  outline: 2px solid var(--el-accent);
  outline-offset: 3px;
}

.el-segmented {
  display: inline-flex;
  flex-wrap: wrap;
  gap: 2px;
  padding: 4px;
  border: 1px solid var(--el-hairline);
  border-radius: 999px;
  background: var(--el-surface-elevated);
}

.el-segmented-item {
  padding: 7px 15px;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: var(--el-muted);
  font-size: var(--el-sm);
  font-weight: 500;
  cursor: pointer;
  transition: background-color 160ms cubic-bezier(0.22, 1, 0.36, 1), color 160ms cubic-bezier(0.22, 1, 0.36, 1);
}

.el-segmented-item:hover {
  color: var(--el-ink);
}

.el-segmented-item[aria-selected='true'] {
  background: var(--el-accent);
  color: var(--el-on-accent);
  font-weight: 600;
}

.el-segmented-item:focus-visible {
  outline: 2px solid var(--el-accent);
  outline-offset: 2px;
}

.el-reveal {
  opacity: 1;
  transform: translateY(0);
  transition: transform 420ms cubic-bezier(0.22, 1, 0.36, 1);
}

.el-reveal:not(.is-revealed) {
  transform: translateY(14px);
}

@media (max-width: 640px) {
  .el-section {
    padding: 56px 16px;
  }

  .el-segmented {
    border-radius: 14px;
  }

  .el-segmented-item {
    border-radius: 10px;
    padding: 7px 12px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .el-reveal,
  .el-btn-primary,
  .el-segmented-item {
    transition: none;
  }

  .el-reveal:not(.is-revealed) {
    transform: none;
  }
}
</style>
