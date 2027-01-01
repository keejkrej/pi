// Run the standalone Railway entry points with the same source resolution as the deployed hub.
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { it } from "node:test";

it("keeps a command across relay loss and hub restart, supports cancellation and revocation", () => {
	execFileSync(process.execPath, ["--conditions=source", join(import.meta.dirname, "../boat/exercise.mjs")], {
		timeout: 60000,
		windowsHide: true,
		stdio: "inherit",
	});
});
