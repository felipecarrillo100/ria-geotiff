// Polygon-mask spikes: a page with a LuciadRIA map that flies over a COG with and without a polygon mask rule.
// The license and the data are the local, git-ignored files of the demo and of this spike: nothing is copied.
import {createReadStream, existsSync, statSync} from "node:fs";
import {dirname, join, normalize, resolve} from "node:path";
import {fileURLToPath} from "node:url";
import {defineConfig, type Plugin} from "vite";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "../../..");
const main = repo;

function rangeFolder(prefix: string, folder: string): Plugin {
    return {
        name: `range-folder${prefix}`,
        configureServer(server) {
            server.middlewares.use(prefix, (req, res, next) => {
                const path = normalize(join(folder, decodeURIComponent((req.url ?? "/").split("?")[0])));
                if (!path.startsWith(folder) || !existsSync(path) || statSync(path).isDirectory()) return next();
                const size = statSync(path).size;
                const match = /bytes=(\d+)-(\d*)/.exec(req.headers.range ?? "");
                res.setHeader("Accept-Ranges", "bytes");
                if (match) {
                    const start = Number(match[1]), end = Math.min(match[2] ? Number(match[2]) : size - 1, size - 1);
                    res.statusCode = 206;
                    res.setHeader("Content-Range", `bytes ${start}-${end}/${size}`);
                    res.setHeader("Content-Length", end - start + 1);
                    createReadStream(path, {start, end}).pipe(res);
                } else {
                    res.setHeader("Content-Length", size);
                    createReadStream(path).pipe(res);
                }
            });
        },
    };
}

export default defineConfig({
    root: here,
    publicDir: false,
    resolve: {dedupe: ["@luciad/ria"]},
    plugins: [
        rangeFolder("/data", resolve(main, "demo/public/data")),
        rangeFolder("/ne", resolve(main, "spikes/polygon-mask/data")),
        {name: "license", configureServer(server) {
            server.middlewares.use("/license.txt", (_req, res) => { createReadStream(resolve(main, "demo/public/license.txt")).pipe(res); });
        }},
    ],
    server: {port: 5301, strictPort: true, fs: {allow: [repo, main]}},
});
