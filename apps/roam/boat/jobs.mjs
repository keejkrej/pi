// A hub-side pi-env command channel. Each exec has one launch and any number of attachments.
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { WebSocketServer } from "ws";
import { journal } from "./journal.mjs";

const holder = readFileSync(new URL("./holder.cjs", import.meta.url), "utf8");
const scope = "pi-roam.hub.commands";
const limit = 16 * 1024 * 1024;
function frame(type, id, json) {
	const body = Buffer.from(JSON.stringify(json));
	const header = Buffer.alloc(13);
	header.writeUInt32BE(9 + body.length);
	header[4] = type;
	header.writeUInt32BE(id, 5);
	header.writeUInt32BE(body.length, 9);
	return Buffer.concat([header, body]);
}

export function jobs(path, internal, machines, connect) {
	const db = new DatabaseSync(path);
	db.exec(`PRAGMA journal_mode=WAL;
		CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY,machine TEXT,request INTEGER,started INTEGER,finished INTEGER,
		state TEXT,folder TEXT,terminal TEXT,stop TEXT,exitCode INTEGER,tail BLOB);
		CREATE INDEX IF NOT EXISTS unfinished ON jobs(finished);`);
	const ledger = journal(db);
	const active = new Map();
	const sockets = new WebSocketServer({ noServer: true, maxPayload: limit + 4, perMessageDeflate: false });
	const shutdown = new AbortController();
	const ping = setInterval(() => {
		for (const socket of sockets.clients) if (socket.readyState === 1) socket.send(frame(6, 0, {}));
	}, 5000);
	ping.unref();
	function cancel(id, mode = "abort") {
		const job = active.get(id);
		if (!job || job.finished) return false;
		job.stop = mode;
		db.prepare("UPDATE jobs SET stop=? WHERE id=?").run(mode, id);
		job.interrupt?.();
		return true;
	}
	// Recovery and model controls cannot enter admission or dispatch. A completed command
	// reuses its original reply stream. Every other outcome goes back to the model immediately.
	function inspect(machine, query, socket, request, calls) {
		const { action, roamJob: id } = query;
		const error = (message) => socket.send(frame(3, request, { code: "unknown", message }));
		const row = ledger.lookup(machine, query);
		if (!row) {
			if (action === "recover") ledger.cancelBeforeLaunch(id);
			return error("Job unavailable in this conversation. Outcome unknown. Inspect the machine before retrying.");
		}
		if (action === "recover" && row.state === "exited") {
			const detach = ledger.follow(id, socket, request, () => calls.delete(request));
			calls.set(request, { detach });
			return;
		}
		const job = active.get(id);
		// A worker may have died while its request was still being prepared on this hub.
		if (action === "cancel" || (action === "recover" && job && !job.dispatched)) cancel(id);
		const answer = () => {
			if (shutdown.signal.aborted || socket.readyState !== 1) return;
			const current = ledger.lookup(machine, query);
			const tail = Buffer.from(job?.tail ?? current.tail ?? [])
				.subarray(-8192)
				.toString("utf8");
			let status;
			if (!current.finished) {
				const phase = current.stop
					? "cancellation requested"
					: current.state === "running" && machines.list().some((m) => m.id === machine && m.online)
						? "running"
						: "reconnecting, outcome unknown";
				status =
					phase + ". Use shell_job with this job ID and action status, wait or cancel. Do not start a duplicate.";
			} else if (current.state === "exited") status = "exited with code " + current.exitCode;
			else if (current.state === "not_started") status = "interrupted before launch. The command did not start.";
			else if (current.state === "unknown")
				status = "interrupted, outcome unknown. Inspect the machine before retrying.";
			else status = current.state + ". Inspect any partial changes before retrying.";
			const text = "Job " + id + " " + status + (tail ? "\nLatest output (up to 8 KiB):\n" + tail : "");
			if (action === "recover") return error("Shell call interrupted. " + text);
			socket.send(frame(2, request, { text }));
		};
		if (action !== "wait" || row.finished || !job) return answer();
		const done = () => {
			detach();
			answer();
		};
		const timer = setTimeout(done, 30000);
		const detach = () => {
			clearTimeout(timer);
			calls.delete(request);
			job.waiters.delete(done);
		};
		job.waiters.add(done);
		calls.set(request, { detach });
	}
	function serve(socket) {
		const calls = new Map();
		let machine;
		socket.on("error", () => socket.terminate());
		const timeout = setTimeout(() => socket.terminate(), 10000);
		socket.on("close", () => {
			clearTimeout(timeout);
			for (const call of calls.values()) call.detach();
		});
		socket.on("message", (data, binary) => {
			try {
				if (!machine) {
					if (binary || data.length > 1024) throw Error();
					const { id, key, token } = JSON.parse(data.toString());
					if (key !== internal || !/^[a-f0-9]{32}$/.test(token) || !machines.list().some((m) => m.id === id))
						throw Error();
					clearTimeout(timeout);
					machine = id;
					socket.send("ready");
					socket.send(Buffer.from("PI-ENV " + token + "\n"));
					return;
				}
				if (!binary || data.length < 13 || data.readUInt32BE() + 4 !== data.length) throw Error();
				const type = data[4],
					request = data.readUInt32BE(5);
				if (type === 6) return;
				const json = JSON.parse(data.toString("utf8", 13, 13 + data.readUInt32BE(9)));
				if (type === 5) {
					const call = calls.get(request);
					if (call?.id) cancel(call.id, json.mode === "kill" ? "kill" : "abort");
					else if (call) {
						call.detach();
						socket.send(frame(3, request, { code: "aborted", message: "Wait interrupted" }));
					}
					return;
				}
				if (type !== 1 || calls.has(request)) throw Error();
				if (json.op === "hello") return socket.send(frame(2, request, { protocol: 1 }));
				if (!machines.list().some((m) => m.id === machine)) throw Error();
				if (json.op === "roamJob") return inspect(machine, json, socket, request, calls);
				if (json.op !== "exec") throw Error();
				let admission;
				try {
					admission = ledger.admit(machine, request, data, json);
				} catch (error) {
					socket.send(
						frame(3, request, { code: error.code === "aborted" ? "aborted" : "unknown", message: error.message }),
					);
					return;
				}
				const { id, created } = admission;
				const detach = ledger.follow(id, socket, request, () => calls.delete(request));
				calls.set(request, { id, detach });
				if (created) void start(created, data);
			} catch {
				socket.terminate();
			}
		});
	}
	function finish(job, state, reply, exitCode) {
		if (job.finished || shutdown.signal.aborted) return;
		ledger.finish(job, state, reply, exitCode);
		for (const done of job.waiters ?? []) done();
	}
	function fail(job, message, code = "unknown") {
		const partial =
			code === "unknown" && job.tail?.length
				? "\nLatest output (up to 8 KiB):\n" + job.tail.subarray(-8192).toString("utf8")
				: "";
		const warning = code === "unknown" ? " Outcome unknown. Inspect the machine before retrying." : "";
		finish(job, code, frame(3, job.request, { code, message: message + " (job " + job.id + ")." + warning + partial }));
	}
	// The spool contains complete pi-env frames, independent of PTY output offsets or console rendering.
	async function drain(job, conn, final) {
		if (!job.handle) {
			const opened = await conn.request("open", { path: job.folder + "output", noFollow: true });
			job.handle = { handle: opened.json.handle, session: opened.session };
		}
		const { handle, session } = job.handle;
		while (!job.finished && !shutdown.signal.aborted) {
			const { payload } = await conn.request("pread", { handle, offset: job.offset, length: 256 * 1024 }, { session });
			if (shutdown.signal.aborted) return;
			if (!payload.length) {
				if (final) fail(job, "Command ended without a result");
				return;
			}
			job.offset += payload.length;
			job.buffer = Buffer.concat([job.buffer, payload]);
			while (job.buffer.length >= 4) {
				const end = job.buffer.readUInt32BE() + 4;
				if (end < 13 || end > limit + 4) throw Error("Invalid output length");
				if (job.buffer.length < end) break;
				const bytes = job.buffer.subarray(0, end);
				job.buffer = job.buffer.subarray(end);
				const type = bytes[4],
					head = 13 + bytes.readUInt32BE(9);
				if (bytes.readUInt32BE(5) !== job.request || head > end) throw Error("Invalid output header");
				const json = JSON.parse(bytes.toString("utf8", 13, head));
				if (type === 4) {
					job.tail = Buffer.concat([job.tail ?? Buffer.alloc(0), bytes.subarray(head)]).subarray(-65536);
					ledger.output(job, bytes);
				} else if (type === 2 || type === 3) {
					finish(
						job,
						type === 2 ? "exited" : json.code === "aborted" ? "aborted" : json.code === "timeout" ? "timeout" : "error",
						bytes,
						json.exitCode,
					);
					return;
				} else throw Error("Unexpected output frame");
			}
		}
	}
	async function follow(job, conn, launch) {
		let reading,
			dirty = false,
			ended = false,
			readError;
		const pump = () => {
			if (reading) {
				dirty = true;
				return;
			}
			reading = drain(job, conn, false)
				.catch((error) => {
					readError = error;
				})
				.finally(() => {
					reading = undefined;
					if (dirty && !ended && !readError && !job.finished) {
						dirty = false;
						pump();
					}
				});
		};
		const interrupt = async () => {
			if (!job.stop || !job.terminal || ended) return;
			const payload = frame(5, job.request, job.stop === "kill" ? { mode: "kill" } : {});
			await conn.request("write", { path: job.folder + "stop", append: false, parents: false }, { payload });
		};
		job.interrupt = () =>
			interrupt().catch(() => {
				if (!ended) conn.close();
			});
		function onEvent(event) {
			if (shutdown.signal.aborted) return;
			if (event.kind === "started" || event.kind === "attached") {
				if (event.kind === "started") job.terminal = event.kept;
				db.prepare("UPDATE jobs SET terminal=?,state='running' WHERE id=?").run(job.terminal, job.id);
				job.interrupt();
			}
			if (event.kind === "output") pump();
		}
		try {
			if (launch) await conn.request("pty", launch, { onEvent });
			else await conn.request("ptyAttach", { id: job.terminal, scope, from: 0 }, { onEvent });
		} finally {
			ended = true;
			job.interrupt = undefined;
			while (reading) await reading;
		}
		if (!job.finished) await drain(job, conn, true);
	}
	async function prepare(job, conn, request) {
		const info = await conn.info();
		if (!info.exe || !info.features?.includes("keptPty")) throw Error("Missing kept terminal support");
		const temp = await conn.request("mkdtemp", { path: info.tmpdir + info.separator + "roam-job-" });
		const folder = temp.json.path;
		if (
			typeof folder !== "string" ||
			!folder.startsWith(info.tmpdir + info.separator + "roam-job-") ||
			!/[\\/]roam-job-[a-zA-Z0-9]{6}$/.test(folder)
		)
			throw Error("Invalid spool directory");
		job.folder = folder + info.separator;
		db.prepare("UPDATE jobs SET folder=? WHERE id=?").run(job.folder, job.id);
		await conn.request("write", { path: job.folder + "request", append: false, parents: false }, { payload: request });
		return {
			argv: [machines.node(job.machine), "--input-type=commonjs", "-e", holder, info.exe, job.folder.slice(0, -1)],
			cwd: info.home,
			env: {},
			inheritEnv: true,
			cols: 80,
			rows: 24,
			keep: { scope, tag: job.id },
		};
	}
	async function start(job, request) {
		job.position ??= 0;
		job.offset = job.position;
		job.buffer = Buffer.alloc(0);
		job.dispatched = !request;
		job.waiters = new Set();
		active.set(job.id, job);
		let conn;
		try {
			let misses = 0;
			while (!shutdown.signal.aborted && !job.finished) {
				const machine = machines.list().find((m) => m.id === job.machine);
				if (!machine) {
					fail(job, "Machine revoked");
					break;
				}
				if (request && job.stop) {
					fail(job, "Cancelled before launch", "aborted");
					break;
				}
				if (!machine.online) {
					if (request) {
						fail(job, "Machine offline before launch", "not_started");
						break;
					}
					await delay(1000, undefined, { signal: shutdown.signal });
					continue;
				}
				conn = connect(job.machine);
				job.conn = conn;
				job.handle = undefined;
				try {
					if (request) {
						const launch = await prepare(job, conn, request);
						if (shutdown.signal.aborted) return;
						if (job.stop) {
							fail(job, "Cancelled before launch", "aborted");
							break;
						}
						// From this point on the launch may have reached the device. Never issue it again.
						ledger.dispatch(job.id);
						request = undefined;
						job.dispatched = true;
						await follow(job, conn, launch);
					} else {
						const listing = await conn.request("ptyList", { scope });
						const found = listing.json.terminals.find((t) => t.tag === job.id);
						if (found) {
							job.terminal = found.id;
							await follow(job, conn);
						} else if (++misses >= 4) {
							// A reboot may leave a completed spool but no live holder.
							try {
								await drain(job, conn, true);
							} catch {
								fail(job, "Command interrupted");
							}
						}
					}
				} catch (error) {
					if (shutdown.signal.aborted) return;
					if (!job.dispatched) fail(job, "Interrupted before launch", "not_started");
					else if (
						!error.fields?.lost &&
						error.message !== "Connection closed" &&
						error.code !== "ECONNRESET" &&
						error.code !== "ENOENT"
					)
						fail(job, "Could not run or recover command. Check the machine and Node installation");
					else if (!error.fields?.lost && ++misses >= 4) fail(job, "Command interrupted");
				}
				if (job.finished || shutdown.signal.aborted) break;
				await conn.close();
				if (shutdown.signal.aborted) return;
				db.prepare("UPDATE jobs SET state='recovering' WHERE id=?").run(job.id);
				await delay(1000, undefined, { signal: shutdown.signal });
			}
			if (conn && job.finished && !shutdown.signal.aborted) {
				if (job.handle)
					await conn.request("close", { handle: job.handle.handle }, { session: job.handle.session }).catch(() => {});
				if (job.terminal) await conn.request("ptyClose", { scope, id: job.terminal }).catch(() => {});
				if (job.folder)
					await conn.request("rm", { path: job.folder.slice(0, -1), recursive: true, force: true }).catch(() => {});
			}
		} catch {
			if (!shutdown.signal.aborted) fail(job, "Command interrupted");
		} finally {
			await conn?.close();
			active.delete(job.id);
		}
	}
	// After restart only collect evidence. Even a request interrupted before dispatch needs a new model decision.
	for (const job of ledger.recover()) {
		if (job.pending !== null || !job.folder) fail(job, "Hub stopped before launch", "not_started");
		else {
			db.prepare("UPDATE jobs SET state='recovering' WHERE id=?").run(job.id);
			void start(job);
		}
	}
	return {
		upgrade: (req, socket, head) => sockets.handleUpgrade(req, socket, head, serve),
		list: () =>
			db
				.prepare(
					"SELECT id,machine,started,finished,state,exitCode FROM jobs ORDER BY finished IS NULL DESC,started DESC LIMIT 100",
				)
				.all(),
		output(id) {
			const row = db.prepare("SELECT state,exitCode,tail FROM jobs WHERE id=?").get(id);
			if (!row) throw Error("Unknown job");
			return {
				state: row.state,
				exitCode: row.exitCode,
				tail: Buffer.from(active.get(id)?.tail ?? row.tail ?? []).toString("utf8"),
			};
		},
		cancel,
		cancelTask(id) {
			if (!cancel(id)) ledger.cancelBeforeLaunch(id);
		},
		async close() {
			shutdown.abort();
			ledger.close();
			clearInterval(ping);
			for (const socket of sockets.clients) socket.terminate();
			sockets.close();
			await Promise.all([...active.values()].map((job) => job.conn?.close()));
			db.close();
		},
	};
}
