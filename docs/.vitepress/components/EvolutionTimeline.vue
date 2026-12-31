<script setup lang="ts">
import { computed, nextTick, ref } from 'vue'

interface TimelineDetail {
  label: string
  value: string
}

interface TimelineEra {
  id: string
  period: string
  label: string
  title: string
  summary: string
  flow: [string, string, string]
  details: TimelineDetail[]
}

const eras: TimelineEra[] = [
  {
    id: 'mirai',
    period: '2020–2022',
    label: 'Mirai 起步',
    title: 'Mirai 与插件生态起步（v0.x）',
    summary: '2020 年 6 月首次提交，基于 mirai-api-http 与自研 mirai-ts 构建机器人框架；陆续沉淀指令热重载、MongoDB、GitHub Webhook、RSS、问答与提醒插件，并于 2021 年迁移至 pnpm monorepo 与 VitePress 文档站。',
    flow: ['mirai-api-http', 'mirai-ts 核心', 'Node 插件机器人'],
    details: [
      { label: '协议与接口', value: 'mirai-api-http + 自研 mirai-ts（非官方协议）' },
      { label: '运行形态', value: '单体框架逐步演进为 pnpm monorepo 与插件集' },
      { label: '关键节点', value: '2020-06 初始提交 · 2021-08 VitePress 文档站 · 2021-12 pnpm 工作区化' },
    ],
  },
  {
    id: 'abstraction',
    period: '2024–2025',
    label: '协议过渡',
    title: '协议分岔与平台抽象',
    summary: '非官方 QQ 协议环境收缩后，先后验证 go-cqhttp、OneBot 11、Koishi 适配与 NapCat（node-napcat-ts）；同时启动自研 qq-sdk，并在 2025 年以官方 QQ 机器人 SDK 重构，抽出平台无关的 AdapterRegistry 与 MessageContext。',
    flow: ['OneBot / 官方 QQ', 'AdapterRegistry', '多适配器框架'],
    details: [
      { label: '协议与接口', value: 'OneBot / NapCat 过渡，启动 qq-sdk 与官方 QQ 适配' },
      { label: '核心抽象', value: '引入 AdapterRegistry 与统一 MessageContext' },
      { label: '关键节点', value: '2024-08 启动 qq-sdk · 2024-09 Hono Webhook 与 QQ 频道 · 2025-03 官方 QQ SDK 重构' },
    ],
  },
  {
    id: 'ai-remote',
    period: '2026 秋',
    label: 'AI 遥控',
    title: '遥控本机 AI 与多端探索（v1.0 RC）',
    summary: '推出统一 el-bot agent / el-bot codex CLI，通过官方 QQ 遥控本机 Codex、CodeBuddy、dsh 与 agy，补齐 Markdown 图片卡片与企业微信接入；同步切换云朵小云形象，并探索过 Tauri、Go 与 nsh（TSX + Rust）跨端原型。',
    flow: ['官方 QQ / 企微', 'Agent CLI + 审批', '本机 AI + 跨端原型'],
    details: [
      { label: '协议与执行', value: '官方 QQ 与企业微信直连本机 Codex / CodeBuddy / dsh / agy' },
      { label: '品牌与客户端', value: '云朵小云形象上线；验证 Tauri / Go / nsh 跨端控制器原型' },
      { label: '关键节点', value: '2026-10 隔离式 QQ 遥控与企微转发 · 2026-11 交互式云朵小云形象上线' },
    ],
  },
  {
    id: 'native-official',
    period: '2026 年底',
    label: '官方与原生',
    title: '官方协议收口与全面原生化',
    summary: '彻底下线并移除 Mirai、go-cqhttp、OneBot、Koishi、NapCat、历史旧插件及旧跨端原型；聚焦 @el-bot/plugin-qq 与 @el-bot/plugin-wecom，落地本地 el-bot daemon / runner、@el-bot/persona 与原生 SwiftUI 6 apps/macos（ElBot.app），官方 iOS 与云端自动化拆分至 YunLeFun/bot。',
    flow: ['官方 QQ / 企微', 'MessageContext + Daemon', 'CLI + 原生 macOS'],
    details: [
      { label: '协议与框架', value: '纯官方 QQ 与企业微信，业务插件统一只依赖 MessageContext' },
      { label: '本地与原生端', value: 'el-bot daemon（SQLite + Paseo）+ SwiftUI 6 ElBot.app；iOS 迁至 YunLeFun/bot' },
      { label: '关键节点', value: '2026-12-27 Daemon / 企微富媒体 / SwiftUI 控制台 · 2026-12-31 收口非官方协议与旧跨端原型' },
    ],
  },
]

const flowLabels = ['入口协议', '核心层', '运行形态'] as const
const activeIndex = ref(0)
const tabRefs = ref<(HTMLButtonElement | null)[]>([])

const activeEra = computed(() => eras[activeIndex.value] ?? eras[0])
const progressPercent = computed(() => (eras.length <= 1 ? 100 : (activeIndex.value / (eras.length - 1)) * 100))

function setTabRef(el: unknown, index: number) {
  tabRefs.value[index] = el instanceof HTMLButtonElement ? el : null
}

function selectEra(index: number) {
  if (index < 0 || index >= eras.length)
    return
  activeIndex.value = index
}

async function moveAndFocus(index: number) {
  selectEra(index)
  await nextTick()
  tabRefs.value[activeIndex.value]?.focus()
}

function handleTabKeydown(event: KeyboardEvent, index: number) {
  if (event.key === 'ArrowRight') {
    event.preventDefault()
    moveAndFocus((index + 1) % eras.length)
  }
  else if (event.key === 'ArrowLeft') {
    event.preventDefault()
    moveAndFocus((index - 1 + eras.length) % eras.length)
  }
  else if (event.key === 'Home') {
    event.preventDefault()
    moveAndFocus(0)
  }
  else if (event.key === 'End') {
    event.preventDefault()
    moveAndFocus(eras.length - 1)
  }
}
</script>

<template>
  <section class="et-root" aria-label="el-bot 演进历程交互时间轴">
    <div class="et-rail-wrap">
      <div class="et-track" aria-hidden="true">
        <div class="et-track-fill" :style="{ width: `${progressPercent}%` }" />
      </div>

      <div class="et-tablist" role="tablist" aria-label="选择演进阶段">
        <button
          v-for="(era, idx) in eras"
          :id="`et-tab-${era.id}`"
          :key="era.id"
          :ref="(el) => setTabRef(el, idx)"
          type="button"
          role="tab"
          class="et-tab"
          :class="{ 'is-active': idx === activeIndex, 'is-passed': idx < activeIndex }"
          :aria-selected="idx === activeIndex"
          :aria-controls="`et-panel-${era.id}`"
          :tabindex="idx === activeIndex ? 0 : -1"
          @click="selectEra(idx)"
          @keydown="handleTabKeydown($event, idx)"
        >
          <span class="et-dot" aria-hidden="true" />
          <span class="et-period">{{ era.period }}</span>
          <span class="et-label">{{ era.label }}</span>
        </button>
      </div>
    </div>

    <div
      :id="`et-panel-${activeEra.id}`"
      class="et-card"
      role="tabpanel"
      :aria-labelledby="`et-tab-${activeEra.id}`"
    >
      <div :key="activeEra.id" class="et-panel-inner">
        <div class="et-head">
          <div class="et-title">{{ activeEra.title }}</div>
          <p class="et-summary">{{ activeEra.summary }}</p>
        </div>

        <ol class="et-flow" aria-label="阶段架构流向">
          <li
            v-for="(node, idx) in activeEra.flow"
            :key="`${activeEra.id}-${idx}`"
            class="et-flow-item"
          >
            <div class="et-flow-node">
              <span class="et-flow-role">{{ flowLabels[idx] }}</span>
              <span class="et-flow-name">{{ node }}</span>
            </div>
            <svg
              v-if="idx < activeEra.flow.length - 1"
              class="et-flow-arrow"
              viewBox="0 0 24 16"
              fill="none"
              aria-hidden="true"
            >
              <path
                d="M2 8h18m0 0-5-5m5 5-5 5"
                stroke="currentColor"
                stroke-width="1.6"
                stroke-linecap="round"
                stroke-linejoin="round"
              />
            </svg>
          </li>
        </ol>

        <dl class="et-details">
          <div v-for="item in activeEra.details" :key="item.label" class="et-detail-row">
            <dt class="et-detail-label">{{ item.label }}</dt>
            <dd class="et-detail-value">{{ item.value }}</dd>
          </div>
        </dl>
      </div>

      <div class="et-footer">
        <span class="et-counter">{{ activeIndex + 1 }} / {{ eras.length }}</span>
        <div class="et-nav-btns">
          <button
            type="button"
            class="et-nav-btn"
            :disabled="activeIndex === 0"
            @click="selectEra(activeIndex - 1)"
          >
            上一阶段
          </button>
          <button
            type="button"
            class="et-nav-btn"
            :disabled="activeIndex === eras.length - 1"
            @click="selectEra(activeIndex + 1)"
          >
            下一阶段
          </button>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.et-root {
  margin: 24px 0 36px;
  padding: 0;
  color: var(--vp-c-text-1);
}

.et-rail-wrap {
  position: relative;
  margin-bottom: 18px;
}

.et-track {
  position: absolute;
  top: 11px;
  left: 12.5%;
  right: 12.5%;
  height: 2px;
  border-radius: 999px;
  background: var(--vp-c-divider);
  overflow: hidden;
  pointer-events: none;
}

.et-track-fill {
  height: 100%;
  border-radius: inherit;
  background: var(--vp-c-brand-1);
  transition: width 220ms cubic-bezier(0.22, 1, 0.36, 1);
}

.et-tablist {
  position: relative;
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 8px;
}

.et-tab {
  appearance: none;
  margin: 0;
  padding: 4px 6px 8px;
  border: 0;
  border-radius: 10px;
  background: transparent;
  color: var(--vp-c-text-2);
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  cursor: pointer;
  text-align: center;
  font: inherit;
  transition: color 180ms cubic-bezier(0.22, 1, 0.36, 1), background-color 180ms cubic-bezier(0.22, 1, 0.36, 1);
}

.et-tab:hover {
  color: var(--vp-c-text-1);
  background: var(--vp-c-bg-soft);
}

.et-tab:focus-visible {
  outline: 2px solid var(--vp-c-brand-1);
  outline-offset: 2px;
}

.et-dot {
  position: relative;
  z-index: 1;
  width: 14px;
  height: 14px;
  border-radius: 50%;
  border: 2px solid var(--vp-c-divider);
  background: var(--vp-c-bg);
  transition: border-color 180ms cubic-bezier(0.22, 1, 0.36, 1), background-color 180ms cubic-bezier(0.22, 1, 0.36, 1), transform 180ms cubic-bezier(0.22, 1, 0.36, 1);
}

.et-tab.is-passed .et-dot {
  border-color: var(--vp-c-brand-1);
  background: var(--vp-c-brand-soft);
}

.et-tab.is-active .et-dot {
  border-color: var(--vp-c-brand-1);
  background: var(--vp-c-brand-1);
  transform: scale(1.15);
}

.et-period {
  font-size: 0.875rem;
  font-weight: 600;
  line-height: 1.3;
  font-variant-numeric: tabular-nums;
  color: var(--vp-c-text-2);
}

.et-tab.is-active .et-period {
  color: var(--vp-c-brand-1);
}

.et-label {
  font-size: 0.8125rem;
  line-height: 1.3;
  color: var(--vp-c-text-2);
}

.et-tab.is-active .et-label {
  color: var(--vp-c-text-1);
  font-weight: 600;
}

.et-card {
  margin: 0;
  padding: 0;
  border: 1px solid var(--vp-c-divider);
  border-radius: 16px;
  background: var(--vp-c-bg-soft);
  overflow: hidden;
}

.et-panel-inner {
  padding: 22px 24px 20px;
  animation: et-fade-in 200ms cubic-bezier(0.22, 1, 0.36, 1) both;
}

.et-head {
  margin: 0;
}

.et-title {
  margin: 0;
  font-size: 1.15rem;
  font-weight: 700;
  line-height: 1.35;
  color: var(--vp-c-text-1);
}

.et-summary {
  margin: 10px 0 0;
  padding: 0;
  font-size: 0.9375rem;
  line-height: 1.65;
  color: var(--vp-c-text-2);
}

.et-flow {
  margin: 20px 0 0;
  padding: 14px 16px;
  list-style: none;
  border: 1px solid var(--vp-c-divider);
  border-radius: 12px;
  background: var(--vp-c-bg);
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
}

.et-flow-item {
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.et-flow-node {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.et-flow-role {
  font-size: 0.75rem;
  line-height: 1.3;
  color: var(--vp-c-text-2);
}

.et-flow-name {
  font-size: 0.875rem;
  font-weight: 600;
  line-height: 1.35;
  color: var(--vp-c-text-1);
  overflow-wrap: anywhere;
}

.et-flow-arrow {
  flex-shrink: 0;
  width: 18px;
  height: 14px;
  color: var(--vp-c-brand-1);
}

.et-details {
  margin: 18px 0 0;
  padding: 0;
  border-top: 1px solid var(--vp-c-divider);
}

.et-detail-row {
  margin: 0;
  padding: 11px 0;
  border-bottom: 1px solid var(--vp-c-divider);
  display: grid;
  grid-template-columns: 96px minmax(0, 1fr);
  gap: 12px;
  align-items: baseline;
}

.et-detail-row:last-child {
  padding-bottom: 0;
  border-bottom: 0;
}

.et-detail-label {
  margin: 0;
  font-size: 0.8125rem;
  font-weight: 600;
  line-height: 1.5;
  color: var(--vp-c-text-2);
}

.et-detail-value {
  margin: 0;
  font-size: 0.875rem;
  line-height: 1.55;
  color: var(--vp-c-text-1);
  font-variant-numeric: tabular-nums;
}

.et-footer {
  margin: 0;
  padding: 12px 24px;
  border-top: 1px solid var(--vp-c-divider);
  background: var(--vp-c-bg);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.et-counter {
  font-size: 0.8125rem;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  color: var(--vp-c-text-2);
}

.et-nav-btns {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

.et-nav-btn {
  appearance: none;
  margin: 0;
  padding: 6px 12px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 8px;
  background: var(--vp-c-bg-soft);
  color: var(--vp-c-text-1);
  font: inherit;
  font-size: 0.8125rem;
  font-weight: 500;
  line-height: 1.3;
  cursor: pointer;
  transition: border-color 160ms cubic-bezier(0.22, 1, 0.36, 1), background-color 160ms cubic-bezier(0.22, 1, 0.36, 1), color 160ms cubic-bezier(0.22, 1, 0.36, 1);
}

.et-nav-btn:hover:not(:disabled) {
  border-color: var(--vp-c-brand-1);
  color: var(--vp-c-brand-1);
}

.et-nav-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.et-nav-btn:focus-visible {
  outline: 2px solid var(--vp-c-brand-1);
  outline-offset: 2px;
}

@keyframes et-fade-in {
  from {
    opacity: 0;
    transform: translateY(6px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}

@media (max-width: 640px) {
  .et-track {
    display: none;
  }

  .et-tablist {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 8px;
  }

  .et-tab {
    padding: 10px 8px;
    border: 1px solid var(--vp-c-divider);
    background: var(--vp-c-bg-soft);
  }

  .et-tab.is-active {
    border-color: var(--vp-c-brand-1);
    background: var(--vp-c-brand-soft);
  }

  .et-panel-inner {
    padding: 18px 16px 16px;
  }

  .et-flow {
    grid-template-columns: 1fr;
    gap: 10px;
    padding: 12px 14px;
  }

  .et-flow-item {
    flex-direction: column;
    align-items: flex-start;
    gap: 6px;
  }

  .et-flow-arrow {
    transform: rotate(90deg);
    margin-left: 2px;
  }

  .et-detail-row {
    grid-template-columns: 1fr;
    gap: 2px;
  }

  .et-footer {
    padding: 12px 16px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .et-track-fill,
  .et-tab,
  .et-dot,
  .et-nav-btn {
    transition: none;
  }

  .et-panel-inner {
    animation: none;
  }
}
</style>
