import js from "@eslint/js";
import reactHooksPlugin from "eslint-plugin-react-hooks";
import meridianPlugin from "./tools/eslint/jsx-uses-vars.js";

export default [
  js.configs.recommended,
  {
    files: ["src/**/*.{js,jsx}"],
    plugins: {
      meridian: meridianPlugin,
      "react-hooks": reactHooksPlugin,
    },
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: "module",
      parserOptions: { ecmaFeatures: { jsx: true } },
      globals: {
        window: "readonly",
        document: "readonly",
        localStorage: "readonly",
        console: "readonly",
        fetch: "readonly",
        setTimeout: "readonly",
        clearTimeout: "readonly",
        setInterval: "readonly",
        clearInterval: "readonly",
        URL: "readonly",
        URLSearchParams: "readonly",
        AbortController: "readonly",
        crypto: "readonly",
        FileReader: "readonly",
        Blob: "readonly",
        navigator: "readonly",
        TextDecoder: "readonly",
        FormData: "readonly",
      },
    },
    rules: {
      "react-hooks/rules-of-hooks": "error",
      "react-hooks/exhaustive-deps": "warn",
      "meridian/jsx-uses-vars": "error",
      "no-empty": ["error", { allowEmptyCatch: true }],
      "no-unused-vars": ["warn", { argsIgnorePattern: "^_" }],
      "no-restricted-syntax": [
        "error",
        {
          selector:
            "AssignmentExpression[left.object.name='draftRef'][left.property.name='current']",
          message:
            "Set a draft through the setter of useLatestState, which writes draftRef before React renders.",
        },
        {
          selector:
            "CallExpression[callee.property.name=/^toLocale(Date|Time)?String$/]:matches([arguments.length=0], [arguments.0.type='Identifier'][arguments.0.name='undefined'])",
          message:
            "Pass the application locale (getActiveLocale) or use src/utils/localeNumber.js. The host locale must not format a number or a date.",
        },
        {
          selector:
            "NewExpression[callee.object.name='Intl'][callee.property.name=/^(NumberFormat|DateTimeFormat)$/]:matches([arguments.length=0], [arguments.0.type='Identifier'][arguments.0.name='undefined'])",
          message:
            "Pass the application locale (getActiveLocale) or use src/utils/localeNumber.js. The host locale must not format a number or a date.",
        },
      ],
    },
  },
];
