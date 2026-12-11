// Resolves "./x.js" imported from a .ts file to "./x.ts" when it exists (Node type stripping).
import {existsSync} from "node:fs";
import {fileURLToPath} from "node:url";
export async function resolve(spec, ctx, next) {
  if (spec.endsWith(".js") && ctx.parentURL?.endsWith(".ts")) {
    const url = new URL(spec, ctx.parentURL);
    const ts = url.href.replace(/\.js$/, ".ts");
    if (existsSync(fileURLToPath(ts))) return next(ts, ctx);
  }
  return next(spec, ctx);
}
