import * as curly from "prettier-plugin-curly";

export default {
  printWidth: 120,
  overrides: [
    {
      files: "*.{js,jsx,mjs,cjs,ts,tsx,mts,cts}",
      options: { plugins: [curly] },
    },
  ],
};
