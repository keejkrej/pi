// Overlay only the hub and plugin sources on the pinned base downloaded by Docker.
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

process.chdir(fileURLToPath(new URL("../../../", import.meta.url)));
const stage = mkdtempSync(join(tmpdir(), "roam-release-"));
function copy(file) {
	const dest = join(stage, "source", file);
	mkdirSync(dirname(dest), { recursive: true });
	copyFileSync(file, dest);
}
copyFileSync("apps/roam/boat/Dockerfile", join(stage, "Dockerfile"));
const plugins = "apps/roam/plugins/";
for (const folder of ["learning", "boat"]) {
	const dir = plugins + folder;
	for (const entry of readdirSync(dir)) if (/\.(tsx?|json)$/.test(entry)) copy(join(dir, entry));
}
for (const file of [
	"gateway.mjs",
	"jobs.mjs",
	"journal.mjs",
	"holder.cjs",
	"hub.mjs",
	"broker.mjs",
	"audit.mjs",
	"github.mjs",
	"git-helper.mjs",
	"lifecycle.mjs",
])
	copy("apps/roam/boat/" + file);
copy(plugins + "search/contract.server.ts");
for (const file of [
	"tools/worker.ts",
	"tools/hosted-shell.ts",
	"coding/place-picker.tsx",
	"coding/project-make.tsx",
	"sessions/change-location.tsx",
	"sessions/contract.web.ts",
	"sessions/folder-browser.tsx",
	"sessions/location-page.tsx",
	"sessions/nearest-defaults.ts",
	"sessions/defaults.ts",
	"sessions/start-location.ts",
	"environments/hosts.ts",
	"environments/server.ts",
	"environments/worker.ts",
	"environments/machines.ts",
	"transcript/model-choice.ts",
])
	copy(plugins + file);
copy(plugins + "translations/sources.ts");
for (const locale of ["de", "es", "fr", "ja", "ko", "zh-Hans", "zh-Hant"]) {
	for (const suffix of [".ts", "/learning.ts", "/plugins.ts"])
		copy(plugins + "translations/catalogs/" + locale + suffix);
}
// The dedicated personal deployment starts learning automatically. Other Roam installs stay opt-in.
const manifest = join(stage, "source", plugins, "learning/plugin.json");
const learning = JSON.parse(readFileSync(manifest, "utf8"));
learning.default = "on";
writeFileSync(manifest, JSON.stringify(learning));
// The hosted hub only uses enrolled machines. Leave SSH off by default.
const ssh = plugins + "ssh/plugin.json";
copy(ssh);
const sshManifest = join(stage, "source", ssh);
writeFileSync(sshManifest, JSON.stringify({ ...JSON.parse(readFileSync(sshManifest, "utf8")), default: "off" }));
console.log(stage);
