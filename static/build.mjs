// Build the GitHub Pages static version into ../docs/.
//
// App.tsx and theme.css are copied verbatim from client/src; only the data
// layer (static/api.ts) and entry (static/main.tsx) differ from the space
// build. Images are decoded from assets-base64/ (the repo stores them as
// base64 text). Dependencies come from NODE_MODULES_DIR if set, else from
// the space checkout's node_modules, else ./node_modules next to this repo.
//
// Usage: bun static/build.mjs
import { cpSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const docs = join(repo, "docs");
const stage = join(repo, ".static-stage");

rmSync(stage, { recursive: true, force: true });
mkdirSync(join(stage, "assets"), { recursive: true });

// Verbatim space sources.
for (const f of ["App.tsx", "theme.css", "globals.d.ts"]) {
  cpSync(join(repo, "client/src", f), join(stage, f));
}
// Static replacements.
cpSync(join(repo, "static/api.ts"), join(stage, "api.ts"));
cpSync(join(repo, "static/main.tsx"), join(stage, "main.tsx"));
// Images: decode the base64 copies kept in the repo.
const imgDir = join(repo, "assets-base64/client/src/assets");
for (const name of [
  "tesla-logo.png", "nvda-logo.png", "googl-logo.png", "avgo-logo.png",
  "spcx-logo.png", "us-flag.png", "check.png", "gfis.png",
]) {
  const b64 = readFileSync(join(imgDir, `${name}.b64`), "utf8");
  writeFileSync(join(stage, "assets", name), Buffer.from(b64, "base64"));
}

// Dependencies.
const nmCandidates = [
  process.env.NODE_MODULES_DIR,
  join(repo, "../..", "ts-spaces/jiao-yi-xiang-qing/node_modules"),
  join(repo, "node_modules"),
].filter(Boolean);
const nm = nmCandidates.find((p) => existsSync(join(p, "react")));
if (!nm) throw new Error("node_modules with react not found; set NODE_MODULES_DIR");
symlinkSync(resolve(nm), join(stage, "node_modules"), "dir");

const tailwind = (await import(join(stage, "node_modules/bun-plugin-tailwind/index.js"))).default;

// Clean previous build outputs but preserve docs/data/ — the same-origin
// quote/K-line JSON refreshed by GitHub Actions must survive rebuilds.
rmSync(join(docs, "assets"), { recursive: true, force: true });
rmSync(join(docs, "index.html"), { force: true });
rmSync(join(docs, ".nojekyll"), { force: true });
mkdirSync(docs, { recursive: true });

const result = await Bun.build({
  entrypoints: [join(stage, "main.tsx")],
  outdir: docs,
  target: "browser",
  minify: true,
  define: { "process.env.NODE_ENV": '"production"' },
  naming: {
    entry: "assets/[name]-[hash].[ext]",
    chunk: "assets/[name]-[hash].[ext]",
    asset: "assets/[name]-[hash].[ext]",
  },
  plugins: [
    tailwind,
    {
      // Images inline as data URLs: docs/ stays all-text, so it can be
      // pushed through text-only channels, and no asset path can break
      // under the Pages /jiao-yi-xiang-qing/ subpath. (Bun's built-in
      // "dataurl" loader emitted empty strings here.)
      name: "png-dataurl",
      setup(build) {
        build.onLoad({ filter: /\.png$/ }, async (args) => {
          const buf = Buffer.from(await Bun.file(args.path).arrayBuffer());
          return {
            contents: `export default "data:image/png;base64,${buf.toString("base64")}";`,
            loader: "js",
          };
        });
      },
    },
  ],
});
if (!result.success) {
  for (const log of result.logs) console.error(log);
  process.exit(1);
}

const js = result.outputs.find((o) => o.path.endsWith(".js"));
const css = result.outputs.find((o) => o.path.endsWith(".css"));
if (!js || !css) throw new Error(`missing js/css output: ${result.outputs.map((o) => o.path)}`);
const rel = (p) => `./${p.slice(docs.length + 1)}`;

writeFileSync(
  join(docs, "index.html"),
  `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover, user-scalable=no" />
    <meta name="color-scheme" content="light dark" />
    <link rel="icon" href="data:," />
    <title>交易详情</title>
    <link rel="stylesheet" href="${rel(css.path)}" />
    <script src="${rel(js.path)}" type="module"></script>
  </head>
  <body>
    <div id="root"></div>
  </body>
</html>
`,
);
// GitHub Pages: skip Jekyll processing.
writeFileSync(join(docs, ".nojekyll"), "");

rmSync(stage, { recursive: true, force: true });
for (const o of result.outputs) console.log(o.path, o.size);
console.log(join(docs, "index.html"));
