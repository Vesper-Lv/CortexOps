import { defineConfig, globalIgnores } from "eslint/config";
import nextCoreWebVitals from "eslint-config-next/core-web-vitals";

const eslintConfig = defineConfig([
  ...nextCoreWebVitals,
  {
    files: ["src/app/**/page.tsx", "src/app/**/layout.tsx", "src/components/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [
            {
              name: "@/server/db",
              message: "UI pages, layouts, and components must not import prisma directly; call src/server/services/* instead."
            }
          ]
        }
      ]
    }
  },
  globalIgnores([".next/**", "node_modules/**", "out/**", "next-env.d.ts"])
]);

export default eslintConfig;
