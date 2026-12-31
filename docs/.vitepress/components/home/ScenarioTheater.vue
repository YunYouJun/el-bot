<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { theaterScenarios } from './showcaseData'

const selectedId = ref(theaterScenarios[0].id)
const currentStep = ref(0)
const isPaused = ref(false)
const sectionRef = ref<HTMLElement>()

const activeScenario = computed(() =>
  theaterScenarios.find(item => item.id === selectedId.value) ?? theaterScenarios[0],
)
const visibleSteps = computed(() => activeScenario.value.steps.slice(0, currentStep.value + 1))

let timer: ReturnType<typeof setInterval> | undefined
let observer: IntersectionObserver | undefined
let reducedMotion = false
let inView = false

function clearTimer() {
  if (timer) {
    clearInterval(timer)
    timer = undefined
  }
}

function startTimer() {
  clearTimer()
  if (reducedMotion || isPaused.value || !inView)
    return
  timer = setInterval(() => {
    const total = activeScenario.value.steps.length
    if (currentStep.value < total - 1)
      currentStep.value++
    else
      clearTimer()
  }, 2600)
}

function selectScenario(id: string) {
  if (selectedId.value === id)
    return
  selectedId.value = id
  currentStep.value = reducedMotion ? activeScenario.value.steps.length - 1 : 0
  isPaused.value = false
  startTimer()
}

function jumpToStep(index: number) {
  currentStep.value = index
  startTimer()
}

function togglePlayback() {
  const total = activeScenario.value.steps.length
  if (currentStep.value >= total - 1) {
    currentStep.value = 0
    isPaused.value = false
    startTimer()
    return
  }
  isPaused.value = !isPaused.value
  if (isPaused.value)
    clearTimer()
  else
    startTimer()
}

onMounted(() => {
  reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
  if (reducedMotion) {
    currentStep.value = activeScenario.value.steps.length - 1
    return
  }
  if (sectionRef.value && 'IntersectionObserver' in window) {
    observer = new IntersectionObserver((entries) => {
      inView = entries.some(entry => entry.isIntersecting)
      if (inView)
        startTimer()
      else
        clearTimer()
    }, { threshold: 0.25 })
    observer.observe(sectionRef.value)
  }
  else {
    inView = true
    startTimer()
  }
})

onBeforeUnmount(() => {
  clearTimer()
  observer?.disconnect()
})
</script>

<template>
  <section ref="sectionRef" class="el-section theater-section" aria-label="核心工作流剧场演示">
    <div class="el-container">
      <div class="section-head">
        <h2>离开电脑，任务依然在你掌控之中</h2>
        <p>切换真实场景，查看消息如何通过官方通道进入本机执行、挂起审批并原路回传。</p>
      </div>

      <div class="theater-controls">
        <div class="el-segmented" role="tablist" aria-label="切换工作流场景">
          <button
            v-for="scenario in theaterScenarios"
            :key="scenario.id"
            type="button"
            role="tab"
            class="el-segmented-item"
            :aria-selected="selectedId === scenario.id"
            @click="selectScenario(scenario.id)"
          >
            {{ scenario.label }}
          </button>
        </div>

        <button type="button" class="theater-playback" @click="togglePlayback">
          {{ currentStep >= activeScenario.steps.length - 1 ? '重播' : (isPaused ? '继续' : '暂停') }}
        </button>
      </div>

      <div class="theater-stage">
        <div class="theater-chat">
          <div class="theater-pane-head">
            <strong>{{ activeScenario.channelName }}</strong>
            <span>{{ activeScenario.title }}</span>
          </div>
          <div class="theater-messages" aria-live="polite">
            <div
              v-for="(step, idx) in visibleSteps"
              :key="`${activeScenario.id}-${idx}`"
              :class="['theater-msg', `is-${step.actor}`]"
            >
              <div class="theater-speaker">{{ step.speaker }}</div>
              <p class="theater-text">{{ step.text }}</p>
              <div v-if="step.approvalMeta" class="theater-approval">
                <code>{{ step.approvalMeta.requestId }} · {{ step.approvalMeta.command }}</code>
                <span>{{ step.approvalMeta.scope }}</span>
              </div>
            </div>
          </div>
        </div>

        <div class="theater-trace">
          <div class="theater-pane-head">
            <strong>本机运行轨迹</strong>
            <span>{{ activeScenario.executorLabel }}</span>
          </div>
          <ol class="trace-list">
            <li
              v-for="(step, idx) in activeScenario.steps"
              :key="`${activeScenario.id}-trace-${idx}`"
              :class="['trace-item', { 'is-active': idx === currentStep, 'is-done': idx < currentStep }]"
            >
              <button type="button" class="trace-trigger" @click="jumpToStep(idx)">
                <span class="trace-index">{{ idx + 1 }}</span>
                <span class="trace-copy">
                  <strong>{{ step.traceTitle }}</strong>
                  <span>{{ step.traceDetail }}</span>
                </span>
              </button>
            </li>
          </ol>
          <p class="theater-summary">
            {{ activeScenario.summary }}
          </p>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.theater-section {
  border-bottom: 1px solid var(--el-hairline);
}

.section-head {
  max-width: 64ch;
  margin-bottom: 28px;
}

.section-head h2 {
  margin: 0;
  color: var(--el-ink);
  font-size: var(--el-h2);
  font-weight: 700;
  line-height: 1.2;
  letter-spacing: -0.025em;
}

.section-head p {
  margin: 12px 0 0;
  color: var(--el-muted);
  font-size: var(--el-body);
  line-height: 1.65;
}

.theater-controls {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  margin-bottom: 22px;
}

.theater-playback {
  padding: 8px 16px;
  border: 1px solid var(--el-hairline-strong);
  border-radius: 999px;
  background: var(--el-surface-elevated);
  color: var(--el-ink);
  font-size: var(--el-sm);
  font-weight: 500;
  cursor: pointer;
  transition: border-color 180ms cubic-bezier(0.22, 1, 0.36, 1), color 180ms cubic-bezier(0.22, 1, 0.36, 1);
}

.theater-playback:hover {
  border-color: var(--el-accent);
  color: var(--el-accent-text);
}

.theater-playback:focus-visible {
  outline: 2px solid var(--el-accent);
  outline-offset: 2px;
}

.theater-stage {
  display: grid;
  grid-template-columns: minmax(0, 1.15fr) minmax(0, 0.85fr);
  border: 1px solid var(--el-hairline);
  border-radius: 20px;
  overflow: hidden;
  background: var(--el-surface-elevated);
}

.theater-chat {
  display: flex;
  flex-direction: column;
  padding: 24px 28px;
  border-right: 1px solid var(--el-hairline);
}

.theater-trace {
  display: flex;
  flex-direction: column;
  padding: 24px 28px;
  background: var(--el-surface-subtle);
}

.theater-pane-head {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding-bottom: 16px;
  border-bottom: 1px solid var(--el-hairline);
}

.theater-pane-head strong {
  color: var(--el-ink);
  font-size: var(--el-body);
  font-weight: 600;
}

.theater-pane-head span {
  color: var(--el-muted);
  font-size: var(--el-sm);
}

.theater-messages {
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding-top: 20px;
  min-height: 290px;
}

.theater-msg {
  padding: 12px 16px;
  border-radius: 14px;
  max-width: 92%;
  animation: msg-rise 260ms cubic-bezier(0.22, 1, 0.36, 1) both;
}

.theater-msg.is-user {
  align-self: flex-end;
  background: var(--el-accent-soft);
  color: var(--el-ink);
}

.theater-msg.is-bot {
  align-self: flex-start;
  background: var(--el-surface-subtle);
  color: var(--el-ink);
}

.theater-msg.is-approval {
  align-self: flex-start;
  width: 92%;
  background: var(--el-warn-soft);
  border-left: 3px solid var(--el-warn);
  color: var(--el-ink);
}

.theater-speaker {
  font-size: var(--el-sm);
  font-weight: 600;
  color: var(--el-muted);
  margin-bottom: 4px;
}

.theater-text {
  margin: 0;
  font-size: var(--el-body);
  line-height: 1.55;
}

.theater-approval {
  margin-top: 10px;
  padding-top: 8px;
  border-top: 1px solid color-mix(in srgb, var(--el-warn) 28%, transparent);
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.theater-approval code {
  font-family: var(--vp-font-family-mono);
  font-size: var(--el-sm);
  color: var(--el-ink);
  word-break: break-word;
}

.theater-approval span {
  font-size: var(--el-sm);
  color: var(--el-muted);
}

.trace-list {
  list-style: none;
  margin: 16px 0 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.trace-trigger {
  width: 100%;
  display: grid;
  grid-template-columns: 28px minmax(0, 1fr);
  gap: 12px;
  align-items: start;
  padding: 12px;
  border: 0;
  border-radius: 12px;
  background: transparent;
  text-align: left;
  cursor: pointer;
  transition: background-color 180ms cubic-bezier(0.22, 1, 0.36, 1), opacity 180ms cubic-bezier(0.22, 1, 0.36, 1);
}

.trace-trigger:hover {
  background: color-mix(in srgb, var(--el-accent) 7%, transparent);
}

.trace-trigger:focus-visible {
  outline: 2px solid var(--el-accent);
  outline-offset: 2px;
}

.trace-index {
  width: 28px;
  height: 28px;
  border-radius: 50%;
  display: grid;
  place-items: center;
  font-size: var(--el-sm);
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  border: 1px solid var(--el-hairline-strong);
  color: var(--el-muted);
  transition: background-color 180ms cubic-bezier(0.22, 1, 0.36, 1), border-color 180ms cubic-bezier(0.22, 1, 0.36, 1), color 180ms cubic-bezier(0.22, 1, 0.36, 1);
}

.trace-item.is-active .trace-trigger {
  background: var(--el-surface-elevated);
}

.trace-item.is-active .trace-index,
.trace-item.is-done .trace-index {
  background: var(--el-accent);
  border-color: var(--el-accent);
  color: var(--el-on-accent);
}

.trace-copy {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.trace-copy strong {
  color: var(--el-ink);
  font-size: var(--el-body);
  font-weight: 600;
  line-height: 1.4;
}

.trace-copy span {
  color: var(--el-muted);
  font-size: var(--el-sm);
  line-height: 1.5;
}

.trace-item:not(.is-active):not(.is-done) .trace-copy {
  opacity: 0.72;
}

.theater-summary {
  margin: auto 0 0;
  padding-top: 18px;
  color: var(--el-muted);
  font-size: var(--el-sm);
  line-height: 1.6;
}

@keyframes msg-rise {
  from {
    opacity: 0;
    transform: translateY(10px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}

@media (max-width: 900px) {
  .theater-stage {
    grid-template-columns: 1fr;
  }

  .theater-chat {
    border-right: 0;
    border-bottom: 1px solid var(--el-hairline);
    padding: 20px;
  }

  .theater-trace {
    padding: 20px;
  }

  .theater-messages {
    min-height: 220px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .theater-msg {
    animation: none;
  }

  .theater-playback,
  .trace-trigger,
  .trace-index {
    transition: none;
  }
}
</style>
