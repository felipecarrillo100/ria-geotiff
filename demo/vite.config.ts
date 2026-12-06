import {createReadStream, existsSync, statSync} from "node:fs";
import {dirname, join, normalize, resolve} from "node:path";
import {fileURLToPath} from "node:url";
import react from "@vitejs/plugin-react";
import {defineConfig, type Plugin} from "vite";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "..");

/**
 * Serves a folder under a URL prefix with HTTP Range support, like a COG host would.
 * Used for the unit-test fixtures (/fixtures/...: small COGs and a manifest) and local demo data (/data/...).
 */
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
                res.setHeader("Content-Type", /\.json$/i.test(path) ? "application/json" : /\.tiff?$/i.test(path) ? "image/tiff" : "application/octet-stream");
                if (match) {
                    const start = Number(match[1]);
                    const end = Math.min(match[2] ? Number(match[2]) : size - 1, size - 1);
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

// Two demos in one application, React and MUI around a LuciadRIA map:
//   cog.html   the library alone: files, URLs and manifests;
//   stac.html  the library fed by a STAC catalog, through stac-finder.
// Both import ria-geotiff from its sources (src/), so every change to the library shows at once.
export default defineConfig({
    root: here,
    resolve: {
        alias: [
            {find: /^ria-geotiff\/ramps$/, replacement: resolve(repo, "src/rs/ramps.ts")},
            {find: /^ria-geotiff\/presets$/, replacement: resolve(repo, "src/rs/presets.ts")},
            {find: /^ria-geotiff\/toolkit$/, replacement: resolve(repo, "src/toolkit.ts")},
            {find: /^ria-geotiff$/, replacement: resolve(repo, "src/index.ts")},
        ],
        // One LuciadRIA for the demo and the library: two copies would conflict (license, singletons).
        dedupe: ["@luciad/ria", "react", "react-dom"],
    },
    appType: "mpa", // missing files are 404s, not index.html
    plugins: [
        react(),
        rangeFolder("/fixtures", resolve(repo, "test/fixtures")),
        rangeFolder("/data", resolve(here, "public/data")),
    ],
    server: {
        port: 5299, strictPort: true, fs: {allow: [repo]},
        // INPE's Brazil Data Cube serves COGs with range requests but without CORS headers, so a browser page on
        // another origin may not read them. The dev server relays the same range requests live (nothing is
        // stored); an application needs an equivalent CORS proxy of its own.
        proxy: {"/inpe": {target: "https://data.inpe.br", changeOrigin: true, rewrite: (path) => path.replace(/^\/inpe/, "")}},
    },
    build: {
        target: "es2022", outDir: resolve(here, "dist"), emptyOutDir: true,
        rollupOptions: {input: {index: resolve(here, "index.html"), cog: resolve(here, "cog.html"), stac: resolve(here, "stac.html")}},
    },
});
