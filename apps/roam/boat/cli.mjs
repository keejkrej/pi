// The Railway CLI proves access to this personal service. Agents only receive their individual relay credentials.
import { execFileSync, spawn } from "node:child_process";
import { lookup } from "node:dns/promises";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const [action, name] = process.argv.slice(2);
const project = process.env.PI_HUB_PROJECT || "6b698721-583e-4067-a777-c87ec722205e";
const dir = join(homedir(), ".pi-roam-relay", project);
const relay = fileURLToPath(new URL("./relay.mjs", import.meta.url));
function run(program, args) {
	return execFileSync(program, args, {
		encoding: "utf8",
		windowsHide: true,
		stdio: ["ignore", "pipe", "inherit"],
	}).trim();
}
function config() {
	if (!/^[a-f0-9-]{36}$/.test(project)) throw Error("Invalid Railway project id");
	const variables = JSON.parse(
		run("railway", ["variable", "list", "-p", project, "-s", "hub", "-e", "production", "--json"]),
	);
	const domain = variables.PI_HUB_ALIAS || variables.RAILWAY_PUBLIC_DOMAIN;
	const web = variables.PI_HUB_DOMAIN || domain;
	if (!/^[a-z0-9.-]+$/.test(web)) throw Error("Invalid web address");
	if (!/^[a-z0-9-]+\.up\.railway\.app$/.test(domain) || !variables.PI_HUB_ADMIN) throw Error("Hub is not configured");
	return { domain, web, admin: variables.PI_HUB_ADMIN.trim() };
}
async function request(path, data = {}) {
	const response = await fetch("https://" + hub.domain + "/_boat/" + path, {
		method: "POST",
		headers: { authorization: "Bearer " + hub.admin },
		body: JSON.stringify(data),
		redirect: "error",
		signal: AbortSignal.timeout(30000),
	});
	if (!response.ok)
		throw Error("Hub " + path + " failed (" + response.status + "). Check the deployment and machine name.");
	return response.json();
}
const boat = process.env.BOAT_BIN || "boat";
const startRelay =
	"chmod 600 /home/user/.roam-machine.json && exec node /home/user/.roam-relay.mjs /home/user/.roam-machine.json";
function inspectBoat() {
	const { sandboxes, pageInfo } = JSON.parse(run(boat, ["list", "--all", "--json", "--no-update"]));
	if (pageInfo?.hasMore) throw Error("Boat inventory is incomplete. Check boat list --all.");
	const matches = sandboxes.filter((row) => row.access === "owner" && row.name === "pi-roam");
	if (matches.length > 1) throw Error("More than one pi-roam sandbox. Rename the unrelated one first.");
	return matches[0];
}
function command(sandbox, script) {
	const answer = JSON.parse(run(boat, ["exec", sandbox, "--json", "--no-update", "--timeout", "180", script]));
	if (answer.exitCode !== 0) throw Error("Boat command failed. Check the sandbox and repository access.");
	return answer.stdout.trim();
}
async function resume(existing, device) {
	const { id, state } = existing;
	if (!device) throw Error("Boat relay is not enrolled. Check the hub before resuming.");
	if (state === "stopped" || state === "archived") run(boat, ["resume", id, "--ttl", "3600", "--no-update"]);
	else if (!["idle", "running", "up"].includes(state))
		throw Error("Boat is " + state + ". Wait for its current operation to finish.");
	const enrolled = command(id, `node -p "require('/home/user/.roam-machine.json').id"`);
	if (enrolled !== device.id) throw Error("Sandbox belongs to another relay.");
	if (!device.online) {
		if (device.transport === "pi-env") command(id, "systemctl --user start pi-roam-agent.service");
		else {
			const running = command(id, "pgrep -f '^(.*[/])?node /home/user/[.]roam-relay[.]mjs ' || true");
			if (!running) {
				const service = command(id, "systemctl --user is-enabled pi-roam-relay.service 2>/dev/null || true");
				if (service === "enabled") command(id, "systemctl --user start pi-roam-relay.service");
				else run(boat, ["exec", id, "--detach", startRelay]);
			}
		}
		for (let i = 0; i < 20; i++) {
			if ((await request("list")).some((row) => row.id === device.id && row.online)) return;
			await delay(1000);
		}
		throw Error("The existing sandbox has not connected. Check its relay.");
	}
}
const file = join(dir, "machine.json");
const enrolled = existsSync(join(dir, "pi-roam-agent", "agent.json"));
const hub = (action === "relay" || action === "install") && enrolled ? undefined : config();
switch (action) {
	case "login": {
		const { url: link } = await request("login");
		const signIn = new URL(link);
		if (signIn.origin !== "https://" + hub.web) throw Error("Unexpected sign-in address");
		if (
			process.argv.includes("--alias") ||
			(!process.argv.includes("--web") && hub.web !== hub.domain && !(await lookup(hub.web).catch(() => null)))
		) {
			signIn.hostname = hub.domain;
			console.error("Using the Railway address for this sign-in.");
		}
		const url = signIn.href;
		if (process.argv.includes("--print")) console.log(url);
		else {
			const [app, ...args] =
				process.platform === "win32"
					? ["rundll32.exe", "url.dll,FileProtocolHandler"]
					: process.platform === "darwin"
						? ["open"]
						: ["xdg-open"];
			spawn(app, [...args, url], { detached: true, windowsHide: true, stdio: "ignore" }).unref();
		}
		break;
	}
	case "pair": {
		if (!name || process.stdout.isTTY)
			throw Error("Pipe pair <machine-id> [node-path] into pi-env install --code-stdin");
		const { code } = await request("pair", { id: name, node: process.argv[4] });
		process.stdout.write(code + "\n");
		break;
	}
	case "install":
	case "relay": {
		if (!enrolled) {
			mkdirSync(dir, { recursive: true, mode: 0o700 });
			const old = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : undefined;
			const device = await request("pair", { id: old?.id, name: name || hostname(), node: process.execPath });
			writeFileSync(file, JSON.stringify({ ...device, domain: hub.domain }), { flag: old ? "w" : "wx", mode: 0o600 });
		}
		const child = spawn(process.execPath, [relay, file, action], { stdio: "inherit", windowsHide: true });
		for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => child.kill());
		child.once("exit", (code) => {
			process.exitCode = code ?? 1;
		});
		break;
	}
	case "resume":
	case "clone":
	case "boat": {
		const deviceName = action === "boat" && name ? name : "Boat";
		const repo = action === "clone" ? name : undefined;
		if (action === "clone" && !/^[a-zA-Z0-9][a-zA-Z0-9-]{0,38}\/[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,99}$/.test(repo ?? ""))
			throw Error("Use clone OWNER/REPO");
		const existing = inspectBoat();
		const registered = (await request("list")).find((row) => row.name === deviceName);
		if (existing) {
			await resume(existing, registered);
			console.log("Connected", existing.id);
			if (repo) {
				const folder = "/home/user/repos/" + repo;
				const url = "https://github.com/" + repo + ".git";
				command(
					existing.id,
					`set -eu; mkdir -p /home/user/repos/${repo.split("/")[0]}; if [ -e ${folder} ]; then test "$(git -C ${folder} remote get-url origin)" = "${url}"; else GIT_TERMINAL_PROMPT=0 git clone -- ${url} ${folder}; fi`,
				);
				console.log("Choose this Boat folder in New project:", folder);
			}
			break;
		}
		if (action !== "boat" || registered)
			throw Error("No matching pi-roam sandbox. Check boat list --all before provisioning.");

		const temp = mkdtempSync(join(tmpdir(), "roam-vm-"));
		const credentials = join(temp, "device.json");
		const device = await request("enroll", { name: name || "Boat" });
		let sandbox;
		try {
			const pairing = await request("pair", { id: device.id });
			writeFileSync(credentials, JSON.stringify({ ...device, ...pairing, domain: hub.domain }), { mode: 0o600 });
			const output = run(boat, [
				"new",
				"--no-env",
				"--inbound",
				"boat-only",
				"--type",
				"small",
				"--ttl",
				"3600",
				"--no-update",
				"--name",
				"pi-roam",
				"--file",
				"/home/user/.roam-relay.mjs=" + relay,
				"--file",
				"/home/user/.roam-machine.json=" + credentials,
			]);
			sandbox = output.match(/\bbx_[a-zA-Z0-9_-]+\b/)?.[0];
			if (!sandbox) throw Error("Boat returned no sandbox id. Check boat list.");
			console.log("Sandbox", sandbox, "device", device.id);
			command(sandbox, startRelay + " install");
		} catch (error) {
			await request("revoke", { id: device.id });
			if (sandbox) run(boat, ["stop", sandbox]);
			throw error;
		} finally {
			rmSync(credentials, { force: true });
			rmSync(temp, { recursive: true });
		}
		break;
	}
	case "rename":
		if (!name || !process.argv[4]) throw Error("Specify a device id and new name");
		console.log(await request("rename", { id: name, name: process.argv[4] }));
		break;
	case "revoke":
		if (!name) throw Error("Specify a device id");
		console.log(await request("revoke", { id: name }));
		break;
	case "check":
		if (!name) throw Error("Specify a machine name");
		console.log(await request("check", { name }));
		break;
	case "output":
	case "cancel":
		if (!name) throw Error("Specify a job id");
		console.log(JSON.stringify(await request(action, { id: name })));
		break;
	case "stats":
		console.log(JSON.stringify(await request("stats"), null, 2));
		break;
	case "list":
	case "jobs":
	case "events":
		console.table(await request(action));
		break;
	default:
		throw Error(
			"Expected login, relay [name], install [name], pair <id> [node-path], jobs, output <id>, cancel <id>, boat [name], resume, clone OWNER/REPO, check <name>, list, events, rename <id> <name> or revoke <id>",
		);
}
