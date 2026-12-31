<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue'
import { codeSamples } from './showcaseData'

const activeId = ref(codeSamples[0].id)
const active = computed(() => codeSamples.find(item => item.id === activeId.value) ?? codeSamples[0])

const copiedCode = ref(false)
const copiedInstall = ref(false)
let codeTimer: ReturnType<typeof setTimeout> | undefined
let installTimer: ReturnType<typeof setTimeout> | undefined

const quickstartCommand = `pnpm add -g el-bot@next
el-bot agent init --agent codex --project /absolute/path/to/repo
el-bot agent check --all && el-bot agent start`

async function copyText(text: string, target: 'code' | 'install') {
  try {
    await navigator.clipboard.writeText(text)
    if (target === 'code') {
      copiedCode.value = true
      clearTimeout(codeTimer)
      codeTimer = setTimeout(() => { copiedCode.value = false }, 1800)
    }
    else {
      copiedInstall.value = true
      clearTimeout(installTimer)
      installTimer = setTimeout(() => { copiedInstall.value = false }, 1800)
    }
  }
  catch {
    // Clipboard access can be denied in restricted browser contexts.
  }
}

onBeforeUnmount(() => {
  clearTimeout(codeTimer)
  clearTimeout(installTimer)
})
</script>

<template>
  <section class="el-section api-section" aria-label="官方平台统一抽象与快速接入">
    <div class="el-container">
      <div class="api-split">
        <div class="api-editorial">
          <h2>全面收口官方协议，一套抽象跑通全平台</h2>
          <p>
            el-bot 已下线 Mirai、go-cqhttp、OneBot 与 NapCat 等非官方协议栈和历史旧插件，将核心收口至平台无关的 AdapterRegistry 与 MessageContext。
          </p>

          <dl class="api-pillars">
            <div class="api-pillar">
              <dt>官方 QQ 与企业微信并轨</dt>
              <dd>同一套命令路由与消息钩子直接驱动 QQ C2C / 群 @ / 全量群消息以及企微智能机器人与群 Webhook。</dd>
            </div>
            <div class="api-pillar">
              <dt>原生各端，拒绝臃肿桥接</dt>
              <dd>本仓库专注开源框架、CLI 与 SwiftUI macOS 控制台；官方 iOS 与云端主动自动化独立在 YunLeFun/bot 演进。</dd>
            </div>
            <div class="api-pillar">
              <dt>安全边界默认就绪</dt>
              <dd>主人配对、项目白名单、持久去重、单次审批与敏感凭据脱敏随开箱即用，不把密钥写入仓库。</dd>
            </div>
          </dl>
        </div>

        <div class="code-stage">
          <div class="code-head">
            <div class="el-segmented" role="tablist" aria-label="切换代码示例">
              <button
                v-for="sample in codeSamples"
                :key="sample.id"
                type="button"
                role="tab"
                class="el-segmented-item"
                :aria-selected="activeId === sample.id"
                @click="activeId = sample.id"
              >
                {{ sample.label }}
              </button>
            </div>
            <button type="button" class="copy-btn" @click="copyText(active.code, 'code')">
              {{ copiedCode ? '已复制' : '复制' }}
            </button>
          </div>
          <div class="code-meta">{{ active.filename }}</div>
          <pre class="code-pre"><code>{{ active.code }}</code></pre>
          <p class="code-note">{{ active.note }}</p>
        </div>
      </div>

      <div class="closing-band">
        <div class="closing-copy">
          <h2>几分钟接入自己的机器</h2>
          <p>准备 Node.js 22.18+ 与官方机器人凭据即可启动。首次运行时，在 QQ 私聊发送终端打印的一次性绑定码。</p>
        </div>

        <div class="closing-command">
          <pre class="closing-pre"><code>{{ quickstartCommand }}</code></pre>
          <button type="button" class="copy-btn" @click="copyText(quickstartCommand, 'install')">
            {{ copiedInstall ? '已复制' : '复制' }}
          </button>
        </div>

        <div class="closing-actions">
          <a class="el-btn-primary" href="/development/codex-remote">阅读完整接入指南</a>
          <div class="closing-links">
            <a href="/development/platform-plugins">平台插件说明</a>
            <a href="/codex/ai-setup">AI 快速接入</a>
            <a href="/guide/history">演进历程</a>
            <a href="/llms.txt">llms.txt</a>
            <a href="https://github.com/YunYouJun/el-bot" target="_blank" rel="noreferrer">GitHub</a>
          </div>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.api-split {
  display: grid;
  grid-template-columns: minmax(0, 0.9fr) minmax(0, 1.1fr);
  gap: 56px;
  align-items: start;
}

.api-editorial h2 {
  margin: 0;
  color: var(--el-ink);
  font-size: var(--el-h2);
  font-weight: 700;
  line-height: 1.2;
  letter-spacing: -0.025em;
}

.api-editorial p {
  margin: 14px 0 0;
  color: var(--el-muted);
  font-size: var(--el-body);
  line-height: 1.65;
}

.api-pillars {
  margin: 28px 0 0;
  border-top: 1px solid var(--el-hairline);
}

.api-pillar {
  padding: 18px 0;
  border-bottom: 1px solid var(--el-hairline);
}

.api-pillar dt {
  font-size: var(--el-body);
  font-weight: 600;
  color: var(--el-ink);
}

.api-pillar dd {
  margin: 6px 0 0;
  color: var(--el-muted);
  font-size: var(--el-body);
  line-height: 1.6;
}

.code-stage {
  border: 1px solid var(--el-hairline);
  border-radius: 20px;
  overflow: hidden;
  background: var(--el-terminal-bg);
  color: var(--el-terminal-text);
}

.code-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 12px 16px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.1);
}

.code-head .el-segmented {
  background: rgba(255, 255, 255, 0.08);
  border-color: rgba(255, 255, 255, 0.12);
}

.code-head .el-segmented-item {
  color: rgba(235, 243, 255, 0.78);
}

.code-head .el-segmented-item[aria-selected='true'] {
  background: #ffffff;
  color: #0b1628;
}

.copy-btn {
  flex-shrink: 0;
  white-space: nowrap;
  padding: 6px 12px;
  border: 1px solid rgba(255, 255, 255, 0.2);
  border-radius: 8px;
  background: transparent;
  color: #eff6ff;
  font-size: var(--el-sm);
  cursor: pointer;
  transition: background-color 160ms cubic-bezier(0.22, 1, 0.36, 1), border-color 160ms cubic-bezier(0.22, 1, 0.36, 1);
}

.copy-btn:hover {
  background: rgba(255, 255, 255, 0.12);
  border-color: rgba(255, 255, 255, 0.35);
}

.copy-btn:focus-visible {
  outline: 2px solid #58b4ff;
  outline-offset: 2px;
}

.code-meta {
  padding: 12px 20px 0;
  color: rgba(186, 210, 238, 0.78);
  font-family: var(--vp-font-family-mono);
  font-size: var(--el-sm);
}

.code-pre {
  margin: 0;
  padding: 14px 20px 20px;
  overflow-x: auto;
  font-family: var(--vp-font-family-mono);
  font-size: var(--el-sm);
  line-height: 1.7;
  color: #eef5ff;
}

.code-note {
  margin: 0;
  padding: 12px 20px 16px;
  border-top: 1px solid rgba(255, 255, 255, 0.08);
  color: rgba(196, 217, 240, 0.85);
  font-size: var(--el-sm);
  line-height: 1.5;
}

.closing-band {
  margin-top: 88px;
  padding-top: 56px;
  border-top: 1px solid var(--el-hairline);
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  gap: 24px;
}

.closing-copy h2 {
  margin: 0;
  color: var(--el-ink);
  font-size: var(--el-h2);
  font-weight: 700;
  line-height: 1.2;
  letter-spacing: -0.025em;
}

.closing-copy p {
  margin: 12px auto 0;
  max-width: 54ch;
  color: var(--el-muted);
  font-size: var(--el-body);
  line-height: 1.65;
}

.closing-command {
  width: min(100%, 720px);
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  padding: 18px 20px;
  border-radius: 16px;
  background: var(--el-terminal-bg);
  text-align: left;
}

.closing-pre {
  margin: 0;
  overflow-x: auto;
  font-family: var(--vp-font-family-mono);
  font-size: var(--el-sm);
  line-height: 1.75;
  color: #eef5ff;
}

.closing-actions {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 18px;
}

.closing-links {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 22px;
}

.closing-links a {
  color: var(--el-muted);
  font-size: var(--el-sm);
  text-decoration: none;
  transition: color 160ms cubic-bezier(0.22, 1, 0.36, 1);
}

.closing-links a:hover {
  color: var(--el-accent-text);
}

@media (max-width: 960px) {
  .api-split {
    grid-template-columns: 1fr;
    gap: 32px;
  }
}

@media (max-width: 640px) {
  .closing-band {
    margin-top: 64px;
    padding-top: 44px;
  }

  .closing-command {
    flex-direction: column;
    align-items: stretch;
  }
}

@media (prefers-reduced-motion: reduce) {
  .copy-btn,
  .closing-links a {
    transition: none;
  }
}
</style>
