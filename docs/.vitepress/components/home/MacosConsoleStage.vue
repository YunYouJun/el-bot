<script setup lang="ts">
import { computed, ref } from 'vue'
import { macosSections } from './showcaseData'

const activeId = ref(macosSections[0].id)
const active = computed(() => macosSections.find(item => item.id === activeId.value) ?? macosSections[0])
const workspaceItems = computed(() => macosSections.filter(item => item.group === '工作区'))
const assetItems = computed(() => macosSections.filter(item => item.group === '策略与资产'))
</script>

<template>
  <section class="el-section console-section" aria-label="原生 macOS 控制台交互预览">
    <div class="el-container">
      <div class="section-head">
        <h2>原生 macOS 控制台，一览本机运行全景</h2>
        <p>ElBot.app 使用 SwiftUI 6 构建，将本机 Runner、Daemon 审批流、人物卡库与云端 DSH 收纳在同一扇窗口和菜单栏中。</p>
      </div>

      <div :class="['mac-frame', { 'has-aura': active.aura }]">
        <div class="mac-aura-ring" aria-hidden="true" />
        <div class="mac-window">
          <div class="mac-titlebar">
            <div class="mac-lights" aria-hidden="true">
              <span />
              <span />
              <span />
            </div>
            <div class="mac-window-title">ElBot</div>
            <div :class="['mac-menubar', `is-${active.menuState}`]">
              <span class="mac-menubar-dot" aria-hidden="true" />
              <span>{{ active.menuLabel }}</span>
            </div>
          </div>

          <div class="mac-body">
            <aside class="mac-sidebar" aria-label="控制台侧边栏导航">
              <div class="mac-group-title">工作区</div>
              <button
                v-for="item in workspaceItems"
                :key="item.id"
                type="button"
                class="mac-nav-item"
                :aria-pressed="activeId === item.id"
                @click="activeId = item.id"
              >
                {{ item.title }}
              </button>

              <div class="mac-group-title">策略与资产</div>
              <button
                v-for="item in assetItems"
                :key="item.id"
                type="button"
                class="mac-nav-item"
                :aria-pressed="activeId === item.id"
                @click="activeId = item.id"
              >
                {{ item.title }}
              </button>
            </aside>

            <div class="mac-content">
              <Transition name="panel-slide" mode="out-in">
                <div :key="active.id" class="mac-panel">
                  <div class="mac-panel-head">
                    <h3>{{ active.title }}</h3>
                    <p>{{ active.subtitle }}</p>
                  </div>

                  <p class="mac-primary-line">
                    {{ active.primaryLine }}
                  </p>

                  <dl class="mac-rows">
                    <div v-for="row in active.rows" :key="row.label" class="mac-row">
                      <dt>{{ row.label }}</dt>
                      <dd :class="row.tone ? `is-${row.tone}` : undefined">{{ row.value }}</dd>
                    </div>
                  </dl>

                  <div class="mac-log">
                    <div v-for="line in active.streamLines" :key="line" class="mac-log-line">
                      {{ line }}
                    </div>
                  </div>
                </div>
              </Transition>
            </div>
          </div>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.console-section {
  border-bottom: 1px solid var(--el-hairline);
  background: var(--el-canvas-alt);
}

.section-head {
  max-width: 64ch;
  margin-bottom: 32px;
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

.mac-frame {
  position: relative;
  border-radius: 22px;
  padding: 2px;
  background: var(--el-hairline);
  isolation: isolate;
}

.mac-aura-ring {
  position: absolute;
  inset: -1px;
  z-index: -1;
  border-radius: 23px;
  opacity: 0;
  background: conic-gradient(from 0deg, #0a84ff, #38bdf8, #8bd3ff, #0a84ff);
  transition: opacity 280ms cubic-bezier(0.22, 1, 0.36, 1);
}

.mac-frame.has-aura .mac-aura-ring {
  opacity: 0.55;
  animation: aura-spin 10s linear infinite;
}

.mac-window {
  border-radius: 20px;
  background: var(--el-surface-elevated);
  overflow: hidden;
  box-shadow: 0 24px 60px rgba(7, 18, 36, 0.12);
}

.mac-titlebar {
  display: grid;
  grid-template-columns: 76px 1fr auto;
  align-items: center;
  padding: 12px 18px;
  border-bottom: 1px solid var(--el-hairline);
  background: var(--el-surface-subtle);
}

.mac-lights {
  display: flex;
  gap: 8px;
}

.mac-lights span {
  width: 11px;
  height: 11px;
  border-radius: 50%;
  background: var(--el-hairline-strong);
}

.mac-lights span:nth-child(1) {
  background: #ff5f57;
}

.mac-lights span:nth-child(2) {
  background: #febc2e;
}

.mac-lights span:nth-child(3) {
  background: #28c840;
}

.mac-window-title {
  text-align: center;
  font-size: var(--el-sm);
  font-weight: 600;
  color: var(--el-ink);
}

.mac-menubar {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: var(--el-sm);
  color: var(--el-muted);
  font-variant-numeric: tabular-nums;
}

.mac-menubar-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--el-muted);
}

.mac-menubar.is-running .mac-menubar-dot {
  background: var(--el-accent);
}

.mac-menubar.is-approval .mac-menubar-dot {
  background: var(--el-warn);
}

.mac-body {
  display: grid;
  grid-template-columns: 220px minmax(0, 1fr);
  min-height: 410px;
}

.mac-sidebar {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 16px 12px;
  border-right: 1px solid var(--el-hairline);
  background: var(--el-surface-subtle);
}

.mac-group-title {
  padding: 10px 10px 4px;
  font-size: var(--el-sm);
  font-weight: 600;
  color: var(--el-muted);
}

.mac-group-title:first-child {
  padding-top: 2px;
}

.mac-nav-item {
  width: 100%;
  padding: 9px 12px;
  border: 0;
  border-radius: 10px;
  background: transparent;
  color: var(--el-ink);
  font-size: var(--el-sm);
  text-align: left;
  cursor: pointer;
  transition: background-color 160ms cubic-bezier(0.22, 1, 0.36, 1), color 160ms cubic-bezier(0.22, 1, 0.36, 1);
}

.mac-nav-item:hover {
  background: color-mix(in srgb, var(--el-accent) 8%, transparent);
}

.mac-nav-item[aria-pressed='true'] {
  background: var(--el-accent);
  color: var(--el-on-accent);
  font-weight: 600;
}

.mac-nav-item:focus-visible {
  outline: 2px solid var(--el-accent);
  outline-offset: 2px;
}

.mac-content {
  padding: 28px 32px;
  display: flex;
  flex-direction: column;
}

.mac-panel {
  display: flex;
  flex-direction: column;
  gap: 20px;
  height: 100%;
}

.mac-panel-head h3 {
  margin: 0;
  font-size: var(--el-body);
  font-weight: 700;
  color: var(--el-ink);
}

.mac-panel-head p {
  margin: 6px 0 0;
  color: var(--el-muted);
  font-size: var(--el-sm);
  line-height: 1.55;
}

.mac-primary-line {
  margin: 0;
  padding: 14px 16px;
  border-radius: 12px;
  background: var(--el-surface-subtle);
  color: var(--el-ink);
  font-size: var(--el-body);
  font-weight: 500;
}

.mac-rows {
  margin: 0;
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0 28px;
}

.mac-row {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  gap: 12px;
  padding: 12px 0;
  border-bottom: 1px solid var(--el-hairline);
  font-size: var(--el-sm);
}

.mac-row dt {
  color: var(--el-muted);
}

.mac-row dd {
  margin: 0;
  color: var(--el-ink);
  font-weight: 500;
  text-align: right;
}

.mac-row dd.is-ok {
  color: var(--el-ok);
}

.mac-row dd.is-warn {
  color: var(--el-warn);
}

.mac-log {
  margin-top: auto;
  padding: 14px 16px;
  border-radius: 12px;
  background: var(--el-terminal-bg);
  color: var(--el-terminal-text);
  font-family: var(--vp-font-family-mono);
  font-size: var(--el-sm);
  line-height: 1.6;
}

.mac-log-line {
  word-break: break-word;
}

.panel-slide-enter-active,
.panel-slide-leave-active {
  transition: opacity 180ms cubic-bezier(0.22, 1, 0.36, 1), transform 180ms cubic-bezier(0.22, 1, 0.36, 1);
}

.panel-slide-enter-from {
  opacity: 0;
  transform: translateY(8px);
}

.panel-slide-leave-to {
  opacity: 0;
  transform: translateY(-6px);
}

@keyframes aura-spin {
  to {
    filter: hue-rotate(14deg);
  }
}

@media (max-width: 820px) {
  .mac-body {
    grid-template-columns: 1fr;
  }

  .mac-sidebar {
    flex-direction: row;
    flex-wrap: wrap;
    border-right: 0;
    border-bottom: 1px solid var(--el-hairline);
  }

  .mac-group-title {
    width: 100%;
    padding: 4px 6px 2px;
  }

  .mac-nav-item {
    width: auto;
  }

  .mac-content {
    padding: 20px;
  }

  .mac-rows {
    grid-template-columns: 1fr;
  }
}

@media (prefers-reduced-motion: reduce) {
  .mac-frame.has-aura .mac-aura-ring {
    animation: none;
  }

  .mac-aura-ring,
  .mac-nav-item,
  .panel-slide-enter-active,
  .panel-slide-leave-active {
    transition: none;
  }
}
</style>
