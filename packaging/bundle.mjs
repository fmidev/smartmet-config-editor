// smack (the checker, and the editor server it loads for `smack edit`) with core and their
// dependencies as one ESM file for the RPM (no node_modules at run time). Input is the tsc output
// (npm run build first). Run through the API: the rolldown command crashed (SIGSEGV) in the
// cibase containers while the API works.
import { rolldown } from "rolldown";

const bundle = await rolldown({
  input: "packages/cli/dist/main.js",
  platform: "node",
  // the ESM builds of packages that ship both: a UMD "main" has requires a bundle cannot follow
  resolve: { mainFields: ["module", "main"] },
});
await bundle.write({ file: "build/rpm/smack.mjs", format: "esm", codeSplitting: false });
await bundle.close();
