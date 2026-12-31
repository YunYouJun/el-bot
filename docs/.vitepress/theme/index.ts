import type { Theme } from 'vitepress'
import DefaultTheme from 'vitepress/theme'
import ChatAvatar from '../components/ChatAvatar.vue'
import ChatMessage from '../components/ChatMessage.vue'
import ChatPanel from '../components/ChatPanel.vue'
import CodexShowcase from '../components/codex/CodexShowcase.vue'
import EvolutionTimeline from '../components/EvolutionTimeline.vue'
import FlowDiagram from '../components/FlowDiagram.vue'
import HomeShowcase from '../components/home/HomeShowcase.vue'
import Layout from './Layout.vue'
import './custom.scss'

export default {
  extends: DefaultTheme,
  Layout,
  enhanceApp({ app }) {
    app.component('HomeShowcase', HomeShowcase)
    app.component('CodexShowcase', CodexShowcase)
    app.component('EvolutionTimeline', EvolutionTimeline)
    app.component('FlowDiagram', FlowDiagram)
    app.component('ChatAvatar', ChatAvatar)
    app.component('ChatMessage', ChatMessage)
    app.component('ChatPanel', ChatPanel)
  },
} satisfies Theme
