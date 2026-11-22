// For the editor, type checks and tests; the build uses tsconfig.build.json.
{
  "compilerOptions": {
    "module": "nodenext",
    // Pinned on purpose: with ESNext, TypeScript would not transform the decorators, and Node
    // does not run standard decorators natively yet.
    "target": "ES2025",
    "lib": ["ES2025", "esnext.decorators"],
    "strict": true,
    "noUncheckedIndexedAccess": true,
    "exactOptionalPropertyTypes": true,
    "noImplicitOverride": true,
    "verbatimModuleSyntax": true,
    "isolatedModules": true,
    "allowImportingTsExtensions": true,
    "rewriteRelativeImportExtensions": true,
    "resolveJsonModule": true,
    "skipLibCheck": true,
    "types": ["node"],
    "noEmit": true
  },
  "include": ["src", "test", "*.config.ts", "vitest.setup.ts"],
  "exclude": ["src/assets"]
}
