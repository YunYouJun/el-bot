import antfu from '@antfu/eslint-config'

export default antfu({
  ignores: ['**/.build/**', '**/.swiftpm/**', 'apps/macos/build/**', 'node_modules/', '**/node_modules/**/', 'dist/', '**/dist/**/', 'logs/', '**/logs/**/', 'docs/', '**/docs/**/', 'coverage', '**/coverage/**'],
  formatters: true,
  unocss: true,
  vue: true,
}, {
  rules: {
    // Avoid mass rewrapping across the repository during the @antfu/eslint-config v11 upgrade.
    'antfu/reasonable-newline': 'off',
    // for nest import
    'ts/consistent-type-imports': 'off',
  },
}, {
  files: ['packages/dsh/web/**'],
  rules: {
    // These views use semantic CSS classes rather than UnoCSS utilities.
    'unocss/order': 'off',
    'unocss/order-attributify': 'off',
  },
})
