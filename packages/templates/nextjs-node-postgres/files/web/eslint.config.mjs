import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: [".next/**", "node_modules/**", "next-env.d.ts", ".mvpb-results/**", "playwright-report/**", "test-results/**"] },
  ...tseslint.configs.recommended,
);
