import js from "@eslint/js";
import { defineConfig } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  { ignores: ["worker/**"] },
  ...nextVitals,
  ...nextTs,
  js.configs.recommended,
]);

export default eslintConfig;
