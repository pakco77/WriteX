import esbuild from "esbuild";
import process from "node:process";
import { readFileSync } from "node:fs";

const production = process.argv[2] === "production";
const context = await esbuild.context({
  entryPoints: ["src/main.ts"],
  bundle: true,
  external: ["obsidian", "electron", "@codemirror/state", "@codemirror/view"],
  format: "cjs",
  logLevel: "info",
  outfile: "main.js",
  platform: "node",
  sourcemap: production ? false : "inline",
  target: "es2022",
  treeShaking: true,
  // Obsidian distributes main.js without node_modules or the source package.
  footer: { js: "/*! " + ["markdown", "common", "highlight"].map(name =>
    "@lezer/" + name + "\n" + readFileSync(new URL("./node_modules/@lezer/" + name + "/LICENSE", import.meta.url), "utf8")
  ).concat(["jiamu-archive", "neurapress"].map(name =>
    readFileSync(new URL("./src/editorial/" + name + ".LICENSE", import.meta.url), "utf8")
  )).join("\n") + " */" },
});

if (production) {
  await context.rebuild();
  await context.dispose();
} else {
  await context.watch();
}
