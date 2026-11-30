import js from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['dist/', 'node_modules/'] },
  js.configs.recommended,
  ...tseslint.configs.recommendedTypeChecked,
  {
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
  },
  { files: ['**/*.js'], ...tseslint.configs.disableTypeChecked },
  {
    // The booking engine must stay independent of WhatsApp (D-016).
    files: ['src/booking/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        { patterns: ['**/channel/**', '**/conversation/**', '**/admin/**'] },
      ],
    },
  },
);
