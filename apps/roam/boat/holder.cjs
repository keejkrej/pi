// Runs inside a kept pi-env terminal. Only notifications use the terminal. The daemon's real
// binary frames go to a private spool so even a long disconnect cannot mix streams or lose bytes.
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const [exe, dir] = process.argv.slice(1);
const file = (name) => path.join(dir, name);
const request = fs.readFileSync(file("request"));
fs.unlinkSync(file("request"));
const out = fs.openSync(file("output"), "wx", 0o600);
const daemon = spawn(exe, ["serve", "--token", "aa"], { stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
const ping = Buffer.from("0000000b0600000000000000027b7d", "hex");
const timer = setInterval(() => daemon.stdin.write(ping), 5000);
const cancel = setInterval(() => {
	if (!fs.existsSync(file("stop"))) return;
	const data = fs.readFileSync(file("stop"));
	if (data.length < 13 || data.readUInt32BE() + 4 !== data.length) return;
	clearInterval(cancel);
	daemon.stdin.write(data);
}, 200);
daemon.stdin.on("error", () => {});
daemon.stdin.write(request);
let buffer = Buffer.alloc(0);
let sync = true;
let finished = false;
daemon.stdout.on("data", (chunk) => {
	buffer = buffer.length ? Buffer.concat([buffer, chunk]) : chunk;
	if (sync) {
		const at = buffer.indexOf(10);
		if (at < 0) return;
		buffer = buffer.subarray(at + 1);
		sync = false;
	}
	let changed = false;
	while (buffer.length >= 4) {
		const end = buffer.readUInt32BE() + 4;
		if (buffer.length < end) break;
		const type = buffer[4];
		if (type !== 6) {
			let start = 0;
			while (start < end) start += fs.writeSync(out, buffer, start, end - start);
			changed = true;
		}
		buffer = buffer.subarray(end);
		if (type === 2 || type === 3) {
			finished = true;
			daemon.stdin.end();
		}
	}
	if (changed) process.stdout.write(".");
});
daemon.on("close", () => {
	clearInterval(timer);
	clearInterval(cancel);
	fs.closeSync(out);
	process.exitCode = finished ? 0 : 1;
});
