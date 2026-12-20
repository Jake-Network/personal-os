import { defineConfig, globalIgnores } from 'eslint/config';
import pluginQuery from '@tanstack/eslint-plugin-query';
import nextVitals from 'eslint-config-next/core-web-vitals';
import nextTs from 'eslint-config-next/typescript';
import prettier from 'eslint-config-prettier/flat';

export default defineConfig([
  ...nextVitals,
  ...nextTs,
  ...pluginQuery.configs['flat/recommended'],
  prettier,
  {
    rules: {
      'no-restricted-globals': ['error', { name: 'confirm', message: '삭제·되돌릴 수 없는 동작은 useConfirm으로 범위를 설명한다.' }],
      'no-restricted-properties': [
        'error',
        { object: 'window', property: 'confirm', message: '삭제·되돌릴 수 없는 동작은 useConfirm으로 범위를 설명한다.' },
      ],
      'no-restricted-syntax': [
        'error',
        {
          selector: "MemberExpression[object.object.name='process'][object.property.name='env'][property.name=/^NEXT_PUBLIC_/]",
          message: 'NEXT_PUBLIC_* 값은 브라우저 번들에 그대로 실린다. 설정은 서버(next.config.ts의 rewrite, /api/*)에서 읽는다.',
        },
      ],
    },
  },
  globalIgnores(['.next/**', 'next-env.d.ts', 'src/api-client/generated/**', 'src/api-client/model/**']),
]);
