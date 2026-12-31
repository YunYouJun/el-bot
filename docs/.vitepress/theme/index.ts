import type { Theme } from 'vitepress'
import DefaultTheme from 'vitepress/theme'
import CodexShowcase from '../components/codex/CodexShowcase.vue'
import EvolutionTimeline from '../components/EvolutionTimeline.vue'
import HomeShowcase from '../components/home/HomeShowcase.vue'
import './custom.scss'

export default {
  extends: DefaultTheme,
  enhanceApp({ app }) {
    app.component('HomeShowcase', HomeShowcase)
    app.component('CodexShowcase', CodexShowcase)
    app.component('EvolutionTimeline', EvolutionTimeline)
  },
} satisfies Theme
