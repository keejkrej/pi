// Bootstrap the pinned upstream binary once. Only pi-env connects to the gateway.
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const file = process.argv[2];
const { code, ...device } = JSON.parse(readFileSync(file, "utf8"));
const state = join(dirname(file), "pi-roam-agent");
const install = process.argv[3] === "install";
if (!/^[a-z0-9.-]+$/.test(device.domain)) throw Error("Invalid gateway");
const system = (process.platform === "win32" ? "windows" : process.platform) + "-" + process.arch;
const folder = join(dirname(file), "env-1.12.0");
const entry = "package/bin/pi-env-" + system + "/pi-env" + (process.platform === "win32" ? ".exe" : "");
const daemon = join(folder, entry);
if (!existsSync(daemon)) {
	mkdirSync(folder, { recursive: true, mode: 0o700 });
	const response = await fetch("https://registry.npmjs.org/@earendil-works/pi-env/-/pi-env-1.12.0.tgz");
	if (!response.ok) throw Error("Unable to download pi-env");
	const bytes = Buffer.from(await response.arrayBuffer());
	if (
		createHash("sha512").update(bytes).digest("base64") !==
		"g1i+gRxSFqPMsupkKV0UPrKIAI86Ot1TB5340Kc6RBfwCtZmFOcfybwbnsd+i8c3paByTs/ySMSdc3LxO7IT6w=="
	)
		throw Error("Unexpected pi-env release");
	const archive = join(folder, process.pid + ".tgz");
	writeFileSync(archive, bytes, { mode: 0o600 });
	try {
		execFileSync("tar", ["-xzf", archive, "-C", folder, entry], { windowsHide: true });
	} finally {
		rmSync(archive);
	}
	chmodSync(daemon, 0o700);
}

const options = { windowsHide: true, stdio: ["pipe", "inherit", "inherit"] };
const flags = ["--state", state];
if (code || install) {
	const args = install ? ["install", "--service-name", "pi-roam-agent"] : ["enroll"];
	if (code) args.push("--gateway", "https://" + device.domain, "--code-stdin");
	else if (!existsSync(join(state, "agent.json"))) throw Error("Enrollment required");
	execFileSync(daemon, [...args, ...flags], { ...options, input: code ? code + "\n" : "" });
	if (code) writeFileSync(file, JSON.stringify(device), { mode: 0o600 });
}
if (!install) {
	const child = spawn(daemon, ["agent", ...flags], { windowsHide: true, stdio: "inherit" });
	for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => child.kill());
	child.once("exit", (status) => {
		process.exitCode = status ?? 1;
	});
}
