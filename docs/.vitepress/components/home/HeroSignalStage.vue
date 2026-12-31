<script setup lang="ts">
import type { MascotController } from '../mascot/types'
import type { ChannelId } from './showcaseData'
import { useData } from 'vitepress'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { createMascot } from '../mascot/controller'
import { xiaoyunCloud } from '../mascot/xiaoyun'
import { signalChannels } from './showcaseData'

const { isDark } = useData()
const activeId = ref<ChannelId>('qq')
const active = computed(() => signalChannels.find(item => item.id === activeId.value) ?? signalChannels[0])

const mascotEl = ref<HTMLButtonElement>()
const stageEl = ref<HTMLElement>()
let mascot: MascotController | undefined
let rafId: number | undefined
const parallax = ref({ x: 0, y: 0 })
const target = { x: 0, y: 0 }
const pulseKey = ref(0)
let reducedMotion = false

const mascotTheme = computed(() => isDark.value
  ? { body: '#6EB8FF', eye: '#081221', blush: '#FFB3C0' }
  : { body: '#1A7AE8', eye: '#FFFFFF', blush: '#FFB3C0' })

function selectChannel(id: ChannelId) {
  if (activeId.value === id)
    return
  activeId.value = id
  pulseKey.value++
  const channel = signalChannels.find(item => item.id === id)
  if (channel)
    mascot?.setExpression(channel.expression)
}

function handlePointerMove(event: PointerEvent) {
  if (reducedMotion || !stageEl.value)
    return
  const rect = stageEl.value.getBoundingClientRect()
  target.x = ((event.clientX - rect.left) / Math.max(rect.width, 1) - 0.5) * 18
  target.y = ((event.clientY - rect.top) / Math.max(rect.height, 1) - 0.5) * 12
}

function handlePointerLeave() {
  target.x = 0
  target.y = 0
}

function tick() {
  parallax.value.x += (target.x - parallax.value.x) * 0.08
  parallax.value.y += (target.y - parallax.value.y) * 0.08
  rafId = requestAnimationFrame(tick)
}

onMounted(() => {
  reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
  if (mascotEl.value) {
    mascot = createMascot(mascotEl.value, {
      rig: xiaoyunCloud,
      expression: active.value.expression,
      theme: mascotTheme.value,
      clickToBlink: true,
    })
  }
  if (!reducedMotion)
    rafId = requestAnimationFrame(tick)
})

watch(isDark, () => mascot?.setTheme(mascotTheme.value))

onBeforeUnmount(() => {
  mascot?.destroy()
  mascot = undefined
  if (rafId !== undefined)
    cancelAnimationFrame(rafId)
})
</script>

<template>
  <section
    ref="stageEl"
    class="hero-stage"
    aria-label="el-bot 宣传主视觉与实时信号流演示"
    @pointermove="handlePointerMove"
    @pointerleave="handlePointerLeave"
  >
    <div class="hero-backdrop" aria-hidden="true">
      <svg
        class="hero-arcs"
        viewBox="0 0 1200 720"
        fill="none"
        preserveAspectRatio="xMidYMin slice"
        :style="{ transform: `translate3d(${parallax.x}px, ${parallax.y}px, 0)` }"
      >
        <circle cx="600" cy="210" r="190" stroke="currentColor" stroke-opacity="0.09" stroke-width="1" />
        <circle cx="600" cy="210" r="320" stroke="currentColor" stroke-opacity="0.07" stroke-width="1" stroke-dasharray="6 10" />
        <circle cx="600" cy="210" r="470" stroke="currentColor" stroke-opacity="0.05" stroke-width="1" />
        <path d="M80 620 C 320 440, 880 440, 1120 620" stroke="currentColor" stroke-opacity="0.07" stroke-width="1" />
      </svg>
    </div>

    <div class="hero-inner">
      <div class="hero-mascot-wrap">
        <span class="hero-mascot-glow" aria-hidden="true" />
        <button
          ref="mascotEl"
          class="hero-mascot-btn"
          type="button"
          aria-label="小云，移动鼠标或点击眨眼"
        />
      </div>

      <h1 class="hero-title">
        <span class="hero-phrase">让官方机器人，</span><span class="hero-phrase">接管本机 AI 工作流</span>
      </h1>
      <p class="hero-subtitle">
        用官方 QQ、企业微信与原生 macOS 控制台直连本机 Codex、CodeBuddy 与 dsh，开源自托管。
      </p>

      <div class="hero-action">
        <a class="el-btn-primary" href="/guide/">快速开始</a>
      </div>

      <div class="signal-workbench">
        <div class="signal-tabs-wrap">
          <div class="el-segmented" role="tablist" aria-label="切换演示通道">
            <button
              v-for="item in signalChannels"
              :key="item.id"
              type="button"
              role="tab"
              class="el-segmented-item"
              :aria-selected="activeId === item.id"
              :aria-controls="`signal-panel-${item.id}`"
              @click="selectChannel(item.id)"
            >
              {{ item.label }}
            </button>
          </div>
        </div>

        <div :id="`signal-panel-${active.id}`" class="signal-grid" role="tabpanel">
          <div class="signal-col">
            <div class="signal-node-head">
              <strong>{{ active.ingressTitle }}</strong>
              <span>{{ active.ingressDetail }}</span>
            </div>
            <p class="signal-prompt">
              {{ active.ingressMessage }}
            </p>
          </div>

          <div class="signal-bus" aria-hidden="true">
            <svg viewBox="0 0 180 192" class="signal-svg" fill="none">
              <path
                v-for="ch in signalChannels"
                :key="ch.id"
                :d="`M 0 ${ch.laneY} C 64 ${ch.laneY}, 56 96, 90 96 C 124 96, 116 ${ch.laneY}, 180 ${ch.laneY}`"
                :class="['signal-wire', { 'is-active': ch.id === activeId }]"
              />
              <path
                :key="`pulse-${pulseKey}-${activeId}`"
                :d="`M 0 ${active.laneY} C 64 ${active.laneY}, 56 96, 90 96 C 124 96, 116 ${active.laneY}, 180 ${active.laneY}`"
                class="signal-pulse"
              />
              <circle cx="90" cy="96" r="18" class="signal-core-ring" />
              <circle cx="90" cy="96" r="7" class="signal-core-dot" />
            </svg>
            <div class="signal-boundary">
              <strong>{{ active.boundaryTitle }}</strong>
              <span>{{ active.boundaryDetail }}</span>
            </div>
          </div>

          <div class="signal-col signal-col--output">
            <div class="signal-node-head">
              <strong>{{ active.executorTitle }}</strong>
              <span>{{ active.executorDetail }}</span>
            </div>
            <ul :key="active.id" class="signal-output">
              <li
                v-for="(line, idx) in active.responseLines"
                :key="line"
                class="signal-output-line"
                :style="{ animationDelay: `${idx * 60}ms` }"
              >
                {{ line }}
              </li>
            </ul>
          </div>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.hero-stage {
  position: relative;
  overflow: hidden;
  padding: calc(var(--vp-nav-height) + 26px) 24px 52px;
  background:
    radial-gradient(ellipse 80% 56% at 50% 0%, var(--el-hero-glow), transparent 70%),
    linear-gradient(180deg, var(--el-canvas-top) 0%, var(--el-canvas) 100%);
  border-bottom: 1px solid var(--el-hairline);
}

.hero-backdrop {
  position: absolute;
  inset: 0;
  pointer-events: none;
  color: var(--el-ink);
  overflow: hidden;
}

.hero-arcs {
  width: 100%;
  height: 100%;
  will-change: transform;
}

.hero-inner {
  position: relative;
  z-index: 1;
  max-width: 1120px;
  margin: 0 auto;
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
}

.hero-mascot-wrap {
  position: relative;
  width: 112px;
  height: 112px;
  display: grid;
  place-items: center;
  margin-bottom: 10px;
}

.hero-mascot-glow {
  position: absolute;
  inset: 12%;
  border-radius: 50%;
  background: radial-gradient(circle, color-mix(in srgb, var(--el-accent) 30%, transparent), transparent 70%);
  filter: blur(18px);
}

.hero-mascot-btn {
  position: relative;
  width: 100%;
  height: 100%;
  padding: 0;
  border: 0;
  background: transparent;
  cursor: pointer;
  filter: drop-shadow(0 14px 24px color-mix(in srgb, var(--el-accent) 24%, transparent));
  -webkit-tap-highlight-color: transparent;
}

.hero-mascot-btn:focus-visible {
  outline: 2px solid var(--el-accent);
  outline-offset: 6px;
  border-radius: 24px;
}

.hero-title {
  margin: 0;
  max-width: 100%;
  color: var(--el-ink);
  font-size: clamp(2.1rem, 4.6vw, 3.75rem);
  font-weight: 700;
  line-height: 1.12;
  letter-spacing: -0.03em;
  text-wrap: balance;
}

.hero-phrase {
  display: inline-block;
  white-space: nowrap;
}

.hero-subtitle {
  margin: 14px 0 0;
  max-width: min(100%, 46rem);
  color: var(--el-muted);
  font-size: var(--el-body);
  line-height: 1.6;
  text-wrap: balance;
}

.hero-action {
  margin-top: 20px;
}

.signal-workbench {
  width: 100%;
  margin-top: 28px;
  border: 1px solid var(--el-hairline);
  border-radius: 20px;
  background: var(--el-surface-elevated);
  backdrop-filter: blur(14px);
  overflow: hidden;
  text-align: left;
}

.signal-tabs-wrap {
  display: flex;
  justify-content: center;
  padding: 12px 20px;
  border-bottom: 1px solid var(--el-hairline);
  background: var(--el-surface-subtle);
}

.signal-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 232px minmax(0, 1.15fr);
  align-items: center;
  gap: 0;
  padding: 20px 26px;
}

.signal-col {
  display: flex;
  flex-direction: column;
  gap: 14px;
  min-width: 0;
}

.signal-node-head {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.signal-node-head strong {
  font-size: var(--el-body);
  font-weight: 600;
  color: var(--el-ink);
}

.signal-node-head span {
  font-size: var(--el-sm);
  color: var(--el-muted);
  line-height: 1.45;
}

.signal-prompt {
  margin: 0;
  padding: 14px 16px;
  border-radius: 12px;
  background: var(--el-surface-subtle);
  border: 1px solid var(--el-hairline);
  color: var(--el-ink);
  font-size: var(--el-sm);
  line-height: 1.55;
  font-family: var(--vp-font-family-mono);
}

.signal-bus {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
  padding: 0 12px;
}

.signal-svg {
  width: 100%;
  height: 112px;
  display: block;
}

.signal-wire {
  stroke: var(--el-hairline-strong);
  stroke-width: 1.5;
  transition: stroke 220ms cubic-bezier(0.22, 1, 0.36, 1), stroke-width 220ms cubic-bezier(0.22, 1, 0.36, 1);
}

.signal-wire.is-active {
  stroke: color-mix(in srgb, var(--el-accent) 48%, transparent);
  stroke-width: 2;
}

.signal-pulse {
  stroke: var(--el-accent);
  stroke-width: 2.8;
  stroke-linecap: round;
  stroke-dasharray: 34 220;
  animation: signal-travel 2.4s cubic-bezier(0.22, 1, 0.36, 1) infinite;
}

.signal-core-ring {
  fill: var(--el-surface-elevated);
  stroke: var(--el-accent);
  stroke-width: 1.5;
  stroke-opacity: 0.55;
}

.signal-core-dot {
  fill: var(--el-accent);
}

.signal-boundary {
  text-align: center;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.signal-boundary strong {
  font-size: var(--el-sm);
  font-weight: 600;
  color: var(--el-accent-text);
}

.signal-boundary span {
  font-size: var(--el-sm);
  color: var(--el-muted);
  line-height: 1.4;
}

.signal-output {
  list-style: none;
  margin: 0;
  min-height: 112px;
  padding: 14px 16px;
  border-radius: 12px;
  background: var(--el-terminal-bg);
  color: var(--el-terminal-text);
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 6px;
  font-family: var(--vp-font-family-mono);
  font-size: var(--el-sm);
  line-height: 1.48;
}

.signal-output-line {
  animation: line-enter 220ms cubic-bezier(0.22, 1, 0.36, 1) both;
}

@keyframes signal-travel {
  0% {
    stroke-dashoffset: 34;
    opacity: 0;
  }
  15%,
  80% {
    opacity: 1;
  }
  100% {
    stroke-dashoffset: -230;
    opacity: 0;
  }
}

@keyframes line-enter {
  from {
    opacity: 0;
    transform: translateY(6px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}

@media (max-width: 960px) {
  .signal-grid {
    grid-template-columns: 1fr;
    gap: 18px;
    padding: 20px;
  }

  .signal-bus {
    padding: 12px 0;
    border-top: 1px dashed var(--el-hairline);
    border-bottom: 1px dashed var(--el-hairline);
  }

  .signal-svg {
    display: none;
  }
}

@media (max-width: 640px) {
  .hero-stage {
    padding: calc(var(--vp-nav-height) + 18px) 16px 48px;
  }

  .hero-mascot-wrap {
    width: 108px;
    height: 108px;
  }

  .signal-workbench {
    margin-top: 28px;
  }

  .signal-tabs-wrap {
    padding: 12px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .signal-pulse,
  .signal-output-line {
    animation: none;
  }

  .signal-wire {
    transition: none;
  }
}
</style>
