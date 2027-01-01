// Public HTTPS terminates at Railway. Only a loopback listener accepts Roam's machine connections.
import { execFile, spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync } from "node:fs";
import { createServer, request } from "node:http";
import { connect } from "node:net";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { promisify } from "node:util";
import { Connection } from "@earendil-works/pi-env";
import { connect as connectMachine, workConnection } from "../plugins/boat/bridge.ts";
import { broker, secret } from "./broker.mjs";
import { github } from "./github.mjs";
import { jobs } from "./jobs.mjs";
import { lifecycle } from "./lifecycle.mjs";

process.umask(0o077);
const dir = process.env.PI_HUB_DIR || "/data/roam";
const domain = process.env.PI_HUB_DOMAIN || process.env.RAILWAY_PUBLIC_DOMAIN;
const hosts = new Set([domain, process.env.PI_HUB_ALIAS].filter(Boolean));
// Roam has a single public host. Only normalize an origin after checking it against the incoming hostname.
function headersForRoam(req) {
	const headers = { ...req.headers, host: domain };
	if (headers.origin === "https://" + req.headers.host) headers.origin = "https://" + domain;
	return headers;
}
const admin = process.env.PI_HUB_ADMIN?.trim();
if (!domain || !admin || admin.length < 48) throw Error("Set RAILWAY_PUBLIC_DOMAIN and PI_HUB_ADMIN");
mkdirSync(dir, { recursive: true, mode: 0o700 });
chmodSync(dir, 0o700);
const internal = secret();
const managed = process.env.PI_BOAT_MACHINE;
const life = lifecycle({
	machine: managed,
	sandbox: process.env.PI_BOAT_SANDBOX,
	key: process.env.PI_BOAT_KEY?.trim(),
	online: () => machines.list().some((row) => row.id === managed && row.online),
});
const machines = broker(join(dir, "machines.sqlite"), internal, life);
const git = github({
	dir,
	domain,
	admin,
	machines,
	connect: (id) =>
		connectMachine(id, Connection, { PI_BRIDGE_PORT: String(bridge.address().port), PI_BRIDGE_SECRET: internal }),
});
const port = 18799;
const loopback = "127.0.0.1";
const bridge = createServer((req, res) => {
	if (req.headers.authorization !== "Bearer " + internal) return res.writeHead(403).end();
	if (req.url === "/wake" && req.method === "POST") {
		if (!machines.list().some((row) => row.id === managed)) return res.writeHead(404).end();
		return life.wake(managed).then(
			() => res.writeHead(204).end(),
			(error) => {
				console.error("Boat wake:", error.message);
				res.writeHead(503).end();
			},
		);
	}
	if (req.url === "/github" && req.method === "POST") return res.end(git.ticket());
	const url = new URL(req.url, "http://localhost");
	if (url.pathname === "/cancel-job" && req.method === "POST") {
		commands.cancelTask(url.searchParams.get("id"));
		return res.writeHead(204).end();
	}
	if (url.pathname === "/named" && req.method === "POST") {
		machines.named(url.searchParams.get("id"), url.searchParams.get("name"));
		return res.writeHead(204).end();
	}
	if (req.url !== "/machines") return res.writeHead(404).end();
	const pending = new Set(machines.pending());
	res.end(JSON.stringify(machines.list().map((row) => ({ ...row, rename: pending.has(row.id) }))));
});
const commands = jobs(join(dir, "commands.sqlite"), internal, machines, (id) =>
	connectMachine(id, Connection, { PI_BRIDGE_PORT: String(bridge.address().port), PI_BRIDGE_SECRET: internal }),
);
bridge.on("upgrade", (req, socket, head) => {
	socket.on("error", () => socket.destroy());
	if (req.url === "/jobs") return commands.upgrade(req, socket, head);
	machines.upgrade(req, socket, head, true);
});
bridge.listen(0, loopback, launch);
const args = ["--conditions=source", "--disable-warning=ExperimentalWarning", "apps/roam/src/bin.ts"];
const flags = ["--dir", dir, "--public-host", domain];
function launch() {
	const env = {
		...process.env,
		PI_BRIDGE_PORT: String(bridge.address().port),
		PI_BRIDGE_SECRET: internal,
		PI_ROAM_LEARNING_FILE: join(dir, "learner.id"),
	};
	delete env.PI_HUB_ADMIN;
	delete env.PI_BOAT_KEY;
	env.PI_ROAM_MACHINE_KIND = "pi.boat.device";
	const child = spawn(process.execPath, [...args, "server", ...flags, "--port", String(port)], {
		env,
		stdio: ["ignore", "pipe", "pipe"],
	});
	// An unsupervised foreground start prints a one-time sign-in URL. Keep it out of deployment logs.
	child.stdout.resume();
	child.stderr.on("data", (chunk) => console.error(chunk.toString().replace(/https?:\/\/\S+/g, "[url]")));
	child.on("exit", (code) => process.exit(code ?? 1));
	process.once("SIGTERM", () => child.kill("SIGTERM"));
}
const target = { host: loopback, port };
// A fixed, harmless command runs over the same transport as the Files pane, without needing model credentials.
async function checkMachine(name) {
	const machine = machines.list().find((row) => row.name === name);
	if (!machine?.online) return { name, online: false };
	const connection = workConnection(machine.id, Connection, {
		PI_BRIDGE_PORT: String(bridge.address().port),
		PI_BRIDGE_SECRET: internal,
	});
	try {
		const signal = AbortSignal.timeout(15000);
		const info = await connection.info(signal);
		let hostname = "";
		const result = await connection.request(
			"exec",
			{ argv: ["hostname"], cwd: info.home, env: {}, inheritEnv: true, timeoutMs: 5000 },
			{
				signal,
				onEvent: (_json, bytes) => {
					if (hostname.length < 256) hostname += Buffer.from(bytes).toString("utf8").slice(0, 256);
				},
			},
		);
		return {
			name,
			online: true,
			os: info.os,
			arch: info.arch,
			hostname: hostname.trim(),
			exitCode: result.json.exitCode,
		};
	} finally {
		await connection.close();
	}
}
// Expose counts to the owner without copying chat text or learning tokens into diagnostics.
function stats() {
	const report = { boat: life.report(), learner: existsSync(join(dir, "learner.id")) };
	const search = join(dir, "server", "search.sqlite");
	if (existsSync(search)) {
		using db = new DatabaseSync(search, { readOnly: true });
		report.history = db
			.prepare(
				"SELECT session, count(*) AS messages, sum(role='user') AS prompts, sum(role='assistant') AS replies FROM messages GROUP BY session",
			)
			.all();
	}
	const learning = join(dir, "server", "learning.sqlite");
	if (existsSync(learning)) {
		using db = new DatabaseSync(learning, { readOnly: true });
		report.learning = db
			.prepare(
				"SELECT (SELECT count(*) FROM progress) AS reviewedConversations, (SELECT count(*) FROM revisions) AS revisions, (SELECT attempts FROM job) AS attempts",
			)
			.get();
	}
	return report;
}
const server = createServer(async (req, res) => {
	if (!hosts.has(req.headers.host)) return res.writeHead(403).end();
	if (req.url === "/v1/oauth/token" || req.url === "/v1/oauth/revoke") return machines.oauth(req, res);
	if (!req.url.startsWith("/_boat/")) {
		const upstream = request({ ...target, method: req.method, path: req.url, headers: headersForRoam(req) }, (out) => {
			// Preserve Roam's path and nonce restrictions on the original Railway hostname.
			const policy = out.headers["content-security-policy"];
			if (policy && req.headers.host !== domain) {
				out.headers["content-security-policy"] = policy
					.replaceAll("https://" + domain + "/", "https://" + req.headers.host + "/")
					.replaceAll("wss://" + domain + ";", "wss://" + req.headers.host + ";");
			}
			res.writeHead(out.statusCode, out.headers);
			out.pipe(res);
		});
		upstream.on("error", () => res.writeHead(503).end());
		req.pipe(upstream);
		return;
	}
	res.setHeader("cache-control", "no-store");
	res.setHeader("content-type", "application/json");
	if (req.url.startsWith("/_boat/github")) return git.handle(req, res, req.headers.host);
	if (req.url === "/_boat/health") {
		try {
			const ready = await fetch("http://127.0.0.1:" + port + "/");
			await ready.body?.cancel();
			return res.writeHead(ready.ok ? 200 : 503).end(JSON.stringify({ ready: ready.ok }));
		} catch {
			return res.writeHead(503).end();
		}
	}
	if (req.method !== "POST" || req.headers.authorization !== "Bearer " + admin) return res.writeHead(403).end();
	try {
		let raw = "";
		for await (const part of req) {
			raw += part;
			if (raw.length > 1024) throw Error();
		}
		const data = JSON.parse(raw || "{}");
		let value;
		switch (req.url) {
			case "/_boat/login": {
				const { stdout } = await promisify(execFile)(process.execPath, [...args, "login", ...flags, "--link"], {
					timeout: 20000,
				});
				const link = stdout.match(/https?:\/\/[^\s]+\/_pi-roam\/sign-in\/owner\/\S*/)?.[0];
				if (!link) throw Error();
				const url = new URL(link);
				value = { url: "https://" + domain + url.pathname + url.search + url.hash };
				break;
			}
			case "/_boat/pair":
				value = machines.pair(data.id ?? machines.enroll(data.name).id, data.node);
				break;
			case "/_boat/jobs":
				value = commands.list();
				break;
			case "/_boat/output":
				value = commands.output(data.id);
				break;
			case "/_boat/cancel":
				value = { requested: commands.cancel(data.id) };
				break;
			case "/_boat/enroll":
				value = machines.enroll(data.name);
				break;
			case "/_boat/rename":
				if (data.id === managed || data.name === "Boat") throw Error("Reserved Boat machine");
				value = machines.rename(data.id, data.name);
				break;
			case "/_boat/revoke":
				value = machines.revoke(data.id);
				break;
			case "/_boat/stats":
				value = stats();
				break;
			case "/_boat/list":
				value = machines.list();
				break;
			case "/_boat/check":
				value = await checkMachine(data.name);
				break;
			case "/_boat/events":
				value = machines.events();
				break;
			default:
				return res.writeHead(404).end();
		}
		res.end(JSON.stringify(value));
	} catch {
		return res.writeHead(400).end();
	}
});
server.on("upgrade", (req, socket, head) => {
	socket.on("error", () => socket.destroy());
	if (!hosts.has(req.headers.host)) return socket.destroy();
	if (req.url.startsWith("/v1/servers/")) return machines.upgradeAgent(req, socket, head);
	if (req.url === "/_boat/relay") return machines.upgrade(req, socket, head, false);
	if (req.headers.origin && req.headers.origin !== "https://" + req.headers.host) return socket.destroy();
	if (!req.url.startsWith("/chord")) return socket.destroy();
	const upstream = connect(target, () => {
		upstream.write(
			"GET " +
				req.url +
				" HTTP/1.1\r\n" +
				Object.entries(headersForRoam(req))
					.map(([k, v]) => k + ": " + v)
					.join("\r\n") +
				"\r\n\r\n",
		);
		upstream.write(head);
		socket.pipe(upstream).pipe(socket);
	});
	upstream.on("error", () => socket.destroy());
	socket.on("close", () => upstream.destroy());
});
server.listen(Number(process.env.PORT || 8080), "0.0.0.0");
