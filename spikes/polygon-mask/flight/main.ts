// The license first, then the application (LuciadRIA reads it when its modules load).
import {setLicenseText} from "@luciad/ria/util/License.js";

setLicenseText(await (await fetch("/license.txt")).text());
await import("./app.js");
