import { existsSync, watch as watchFile } from "node:fs";
import { copyFile, mkdir } from "node:fs/promises";
import { builtinModules } from "node:module";
import process from "node:process";
import esbuild from "esbuild";

const production = process.argv[2] === "production";
const cssSource = "src/styles.css";
const cssTarget = "styles.css";

async function copyCss() {
  if (!existsSync(cssSource)) return;
  await copyFile(cssSource, cssTarget);
}

const context = await esbuild.context({
  entryPoints: ["src/main.ts"],
  outfile: "main.js",
  bundle: true,
  format: "cjs",
  platform: "browser",
  target: "es2020",
  logLevel: "info",
  sourcemap: production ? false : "inline",
  minify: production,
  treeShaking: true,
  legalComments: "none",
  external: [
    "obsidian",
    "electron",
    "@codemirror/*",
    "@lezer/*",
    ...builtinModules,
    ...builtinModules.map((name) => `node:${name}`),
  ],
});

if (production) {
  await context.rebuild();
  await copyCss();
  await context.dispose();
} else {
  await copyCss();
  await context.watch();
  if (existsSync(cssSource)) {
    watchFile(cssSource, { persistent: true }, () => {
      copyCss().catch((error) => console.error("[kmb] CSS copy failed", error));
    });
  }
  console.log("[kmb] watching src/main.ts and src/styles.css");
}
