import tseslint from "typescript-eslint";

export default tseslint.config(
  // template sources contain {{placeholders}} and are verified by rendering them (scripts/verify-templates)
  { ignores: ["**/dist/**", "**/node_modules/**", ".turbo/**", "packages/templates/*/files/**", "**/bundle/**", "**/bundle.mjs"] },
  ...tseslint.configs.recommended,
);
