// Lets Node run the spikes' TypeScript directly: "./x.js" imports from .ts files resolve to "./x.ts".
import {register} from "node:module";
register("./hooks.mjs", import.meta.url);
