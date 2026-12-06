#!/usr/bin/env node
// Is the declared range of LuciadRIA (peerDependencies: ">=2024.1") true for the typings? Installs the first release
// of each line in a temporary folder (nothing in this repository changes) and type-checks the library against each.
// It does not run the tests against them: the test suite runs in Node, and the older LuciadRIA releases only load in
// a browser. So this proves that the library compiles against those releases, not that it was run on them: the
// release it is tested with is the one in devDependencies. Needs access to the registry that serves @luciad/ria.
// Not part of `npm run verify`: run it before a release, and when the peer range changes.
//
//   node scripts/check-ria-range.mjs                 the default releases
//   node scripts/check-ria-range.mjs 2024.1.0 2026.1.3
import {execFileSync, spawnSync} from "node:child_process";
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {dirname, join, resolve} from "node:path";
import {fileURLToPath} from "node:url";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const versions = process.argv.slice(2).length ? process.argv.slice(2) : ["2024.1.0", "2025.0.0", "2026.0.0"];
const work = mkdtempSync(join(tmpdir(), "ria-range-"));
const run = (command, args, options = {}) => spawnSync(command, args, {encoding: "utf8", ...options});
let failed = false;
try {
    for (const version of versions) {
        const dir = join(work, version);
        mkdirSync(dir);
        writeFileSync(join(dir, "package.json"), JSON.stringify({name: "ria-range", private: true}));
        execFileSync("npm", ["install", "--no-audit", "--no-fund", "--ignore-scripts", `@luciad/ria@${version}`], {cwd: dir, stdio: "ignore"});
        const ria = join(dir, "node_modules/@luciad/ria");
        writeFileSync(join(dir, "tsconfig.json"), JSON.stringify({
            extends: join(repo, "tsconfig.json"),
            compilerOptions: {noEmit: true, declaration: false, declarationMap: false, sourceMap: false, rootDir: "/", baseUrl: repo,
                paths: {"@luciad/ria/*": [`${ria}/*`], geotiff: ["node_modules/geotiff"], "geotiff/*": ["node_modules/geotiff/*"]}},
            include: [join(repo, "src")],
        }));
        const types = run("npx", ["tsc", "-p", join(dir, "tsconfig.json")], {cwd: repo});
        const errors = (types.stdout.match(/error TS/g) ?? []).length;
        console.log(`LuciadRIA ${version}: types ${errors === 0 ? "ok" : `${errors} error(s)`}`);
        if (errors) { failed = true; console.log(types.stdout.split("\n").slice(0, 12).join("\n")); }
    }
} finally {
    rmSync(work, {recursive: true, force: true});
}
process.exit(failed ? 1 : 0);
