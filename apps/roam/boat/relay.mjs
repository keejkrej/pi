// Run in the foreground on the execution machine. Only the per-machine credential is needed.
import { spawn, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, mkdirSync, existsSync, chmodSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const file = process.argv[2];
const { id, key, domain } = JSON.parse(readFileSync(file, "utf8"));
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
const channels = new Set();
function open(channel) {
	const socket = new WebSocket("wss://" + domain + "/_boat/relay");
	socket.binaryType = "arraybuffer";
	socket.onopen = () => socket.send(JSON.stringify({ id, key, channel }));
	socket.onerror = () => socket.close();
	return socket;
}
function serve({ channel, token }) {
	if (!/^[a-f0-9]{64}$/.test(channel) || !/^[a-f0-9]{1,128}$/.test(token)) return;
	const socket = open(channel);
	channels.add(socket);
	let child;
	socket.onmessage = ({ data }) => {
		if (data === "ready" && !child) {
			child = spawn(daemon, ["serve", "--token", token], { windowsHide: true, stdio: ["pipe", "pipe", "ignore"] });
			child.once("error", () => socket.close());
			child.once("exit", () => socket.close());
			child.stdin.on("error", () => socket.close());
			child.stdout.on("data", (chunk) => {
				if (socket.bufferedAmount > 64 * 1024 * 1024) socket.close();
				else if (socket.readyState === 1) socket.send(chunk);
			});
		} else if (child && data instanceof ArrayBuffer && child.stdin.writableLength < 64 * 1024 * 1024)
			child.stdin.write(Buffer.from(data));
		else socket.close();
	};
	socket.onclose = () => {
		channels.delete(socket);
		child?.stdin.end();
		if (child)
			setTimeout(() => {
				if (child.exitCode === null) child.kill();
			}, 3000).unref();
	};
}
console.log("Relay grants " + domain + " full execution as the current user. Stop with Ctrl+C.");
let backoff = 1000;
for (;;) {
	const control = open();
	await new Promise((resolve) => {
		control.onmessage = ({ data }) => {
			if (data === "ready") {
				backoff = 1000;
				console.log("Connected", id);
				return;
			}
			try {
				serve(JSON.parse(data));
			} catch {
				control.close();
			}
		};
		control.onclose = resolve;
	});
	for (const socket of channels) socket.close();
	await delay(backoff);
	backoff = Math.min(30000, backoff * 2);
}
