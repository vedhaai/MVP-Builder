import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["dist/**", "node_modules/**", ".mvpb-results/**", "playwright-report/**", "test-results/**", "public/**"] },
  ...tseslint.configs.recommended,
);
