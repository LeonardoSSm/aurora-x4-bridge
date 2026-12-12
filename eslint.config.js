// @ts-check
import js from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['**/dist/**', '**/node_modules/**', 'coverage/**'] },
  js.configs.recommended,
  ...tseslint.configs.strict,
  {
    languageOptions: {
      globals: { process: 'readonly', console: 'readonly', URL: 'readonly' },
    },
    rules: {
      // Mutating APIs are forbidden in the reader/collector (read-only contract).
      'no-restricted-imports': [
        'error',
        { paths: [{ name: 'node:child_process', message: 'C00 é somente leitura: sem execução de processos.' }] },
      ],
      'no-restricted-properties': [
        'error',
        ...['writeFile', 'writeFileSync', 'appendFile', 'appendFileSync', 'createWriteStream', 'unlink', 'unlinkSync', 'rm', 'rmSync', 'rename', 'renameSync', 'truncate', 'truncateSync'].map((property) => ({
          object: 'fs',
          property,
          message: 'Código de produção não escreve em disco (contrato read-only).',
        })),
      ],
    },
  },
  {
    // Tests may write temp files and spawn a second process (to prove the reader never blocks the
    // game's writes). Production code under src/ keeps both restrictions.
    files: ['**/test/**/*.ts'],
    rules: { 'no-restricted-properties': 'off', 'no-restricted-imports': 'off' },
  },
);
