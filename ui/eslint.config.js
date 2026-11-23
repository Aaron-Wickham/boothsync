// ESLint for the UI: the React hooks rules, which nine `eslint-disable react-hooks/...` comments in
// the code were written for while no ESLint was installed (audit U26).
//
// The parser is Babel's (TypeScript and JSX syntax, no type information): typescript-eslint needs the
// `typescript` package's JS API below 6.1 and this project is on TypeScript 7. Types are checked by
// `tsc --noEmit`; this file is only about hooks. Move to typescript-eslint when it supports TS 7.
//
// The plugin's "recommended" set also carries the React Compiler rules (refs read in render, state set
// in effects, ...). They are off: the code writes `ref.current` during render on purpose in many hooks
// (the "latest value" pattern), and turning them on is its own piece of work.
import babelParser from "@babel/eslint-parser";
import reactHooks from "eslint-plugin-react-hooks";

/** Babel reads the syntax straight from its parser plugins: no presets, no config files, nothing transformed. */
const parse = (plugins) => ({
  parser: babelParser,
  ecmaVersion: "latest",
  sourceType: "module",
  parserOptions: { requireConfigFile: false, babelOptions: { babelrc: false, configFile: false, parserOpts: { plugins } } },
});

const hooks = {
  plugins: { "react-hooks": reactHooks },
  linterOptions: { reportUnusedDisableDirectives: "warn" },
  rules: {
    "react-hooks/rules-of-hooks": "error",
    "react-hooks/exhaustive-deps": "warn",
  },
};

export default [
  { ignores: ["dist/**", "node_modules/**"] },
  { files: ["src/**/*.ts"], languageOptions: parse(["typescript"]), ...hooks },
  { files: ["src/**/*.tsx"], languageOptions: parse(["typescript", "jsx"]), ...hooks },
];
