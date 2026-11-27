// The LuciadRIA license must be set before any RIA module that needs it is evaluated, so the application is loaded
// dynamically after it. The license file is not part of the repository: see demo/README.md.
import {setLicenseText} from "@luciad/ria/util/License.js";

const response = await fetch("./license.txt");
const text = response.ok ? await response.text() : "";
const root = document.getElementById("root")!;
if (!text || text.trimStart().startsWith("<")) {
    root.textContent = "No LuciadRIA license: copy your development license to demo/public/license.txt (see demo/README.md) and reload.";
    root.style.cssText = "padding:24px;font:14px system-ui;color:#fca5a5;background:#0b0f17;height:100%";
} else {
    setLicenseText(text);
    // Each page names its application.
    const app = document.querySelector<HTMLScriptElement>("script[data-app]")?.dataset.app;
    if (app === "stac") await import("./stac/main.js");
    else await import("./cog/main.js");
}
