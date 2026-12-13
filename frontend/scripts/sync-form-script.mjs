import { copyFileSync, mkdirSync } from "node:fs";

const destination = new URL("../public/downloads/Code.gs", import.meta.url);
mkdirSync(new URL("../public/downloads/", import.meta.url), { recursive: true });
copyFileSync(new URL("../../backend/google_apps_script/Code.gs", import.meta.url), destination);
