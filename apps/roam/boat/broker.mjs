// Authenticated outbound control socket per machine. Each pi-env connection uses its own short-lived data socket.
import { randomBytes, createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { WebSocketServer } from "ws";
import { frames } from "./audit.mjs";

export const secret = () => randomBytes(32).toString("hex");
const hash = (value) => createHash("sha256").update(value).digest("hex");
function checkName(name) {
	if (typeof name !== "string" || !/^[-a-zA-Z0-9_. ]{1,63}$/.test(name) || !name.trim()) throw Error("bad name");
}
export function broker(path, internal, lifecycle) {
	const db = new DatabaseSync(path);
	db.exec(`PRAGMA journal_mode=WAL;
 CREATE TABLE IF NOT EXISTS machines(id TEXT PRIMARY KEY, name TEXT UNIQUE, digest TEXT, revoked INTEGER DEFAULT 0);
 CREATE TABLE IF NOT EXISTS pending_names(id TEXT PRIMARY KEY);
 CREATE TABLE IF NOT EXISTS events(seq INTEGER PRIMARY KEY,at INTEGER,machine TEXT,channel TEXT,request INTEGER,operation TEXT,bytes INTEGER);`);
	const log = db.prepare("INSERT INTO events(at,machine,channel,request,operation,bytes) VALUES(?,?,?,?,?,?)");
	const online = new Map(),
		slots = new Map();
	const sockets = new WebSocketServer({ noServer: true, maxPayload: 17 * 1024 * 1024, perMessageDeflate: false });
	const heartbeat = setInterval(() => {
		for (const s of sockets.clients) {
			if (s.waiting) s.terminate();
			else {
				s.waiting = true;
				s.ping();
			}
		}
	}, 20000);
	heartbeat.unref();
	function accept(socket, local) {
		socket.on("error", () => socket.terminate());
		socket.on("pong", () => {
			socket.waiting = false;
		});
		const timer = setTimeout(() => socket.terminate(), 12000);
		socket.on("close", () => clearTimeout(timer));
		socket.once("message", (raw) => {
			clearTimeout(timer);
			try {
				if (raw.length > 1024) throw Error();
				const { id, key, channel, token } = JSON.parse(raw.toString());
				if (typeof id !== "string" || typeof key !== "string") throw Error();
				const row = db.prepare("SELECT digest FROM machines WHERE id=? AND revoked=0").get(id);
				if (!row) throw Error();
				if (local) {
					if (key !== internal || typeof token !== "string" || !/^[a-f0-9]{1,128}$/.test(token)) throw Error();
					const agent = online.get(id);
					if (!agent) throw Error();
					const channel = secret();
					const deadline = setTimeout(() => socket.terminate(), 15000);
					slots.set(channel, { id, socket, deadline });
					socket.once("close", () => {
						clearTimeout(deadline);
						slots.delete(channel);
					});
					agent.send(JSON.stringify({ channel, token }));
					return;
				}
				if (row.digest !== hash(key)) throw Error();
				if (!channel) {
					if (online.has(id)) throw Error();
					online.set(id, socket);
					lifecycle.connected(id);
					log.run(Date.now(), id, null, null, "online", 0);
					socket.once("close", () => {
						online.delete(id);
						for (const slot of slots.values()) if (slot.id === id) slot.socket.terminate();
						log.run(Date.now(), id, null, null, "offline", 0);
					});
					socket.send("ready");
					return;
				}
				const slot = slots.get(channel);
				if (!slot || slot.id !== id || slot.active) throw Error();
				slot.active = true;
				clearTimeout(slot.deadline);
				socket.once("close", () => lifecycle.closed(channel));
				const audit = (request, op, size) => {
					lifecycle.event(id, channel, request, op);
					log.run(Date.now(), id, channel.slice(0, 16), request, op, size);
				};
				const pipe = (from, to, sync) => {
					const inspect = frames(audit, sync);
					from.on("message", (data, binary) => {
						try {
							if (!binary || to.bufferedAmount > 64 * 1024 * 1024) throw Error();
							inspect(data);
							to.send(data, { binary: true });
						} catch {
							from.terminate();
						}
					});
					from.once("close", () => to.terminate());
				};
				pipe(slot.socket, socket, false);
				pipe(socket, slot.socket, true);
				slot.socket.send("ready");
				socket.send("ready");
			} catch {
				socket.terminate();
			}
		});
	}
	return {
		upgrade: (req, socket, head, local) => sockets.handleUpgrade(req, socket, head, (s) => accept(s, local)),
		authenticated(id, key) {
			if (typeof id !== "string" || typeof key !== "string" || !online.has(id)) return false;
			return db.prepare("SELECT digest FROM machines WHERE id=? AND revoked=0").get(id)?.digest === hash(key);
		},
		list: () =>
			db
				.prepare("SELECT id,name FROM machines WHERE revoked=0")
				.all()
				.map((row) => ({ ...row, online: online.has(row.id) })),
		enroll(name) {
			checkName(name);
			const id = secret().slice(0, 32),
				key = secret();
			db.prepare("INSERT INTO machines(id,name,digest) VALUES(?,?,?)").run(id, name, hash(key));
			return { id, key };
		},
		rename(id, name) {
			checkName(name);
			db.exec("BEGIN IMMEDIATE");
			try {
				if (!db.prepare("UPDATE machines SET name=? WHERE id=? AND revoked=0").run(name, id).changes)
					throw Error("unknown machine");
				db.prepare("INSERT OR IGNORE INTO pending_names(id) VALUES(?)").run(id);
				db.exec("COMMIT");
				return { id, name };
			} catch (error) {
				db.exec("ROLLBACK");
				throw error;
			}
		},
		// Only explicit renames change an existing Roam label. Retain them until the plugin catches up.
		pending: () => db.prepare("SELECT id FROM pending_names").all().map(({ id }) => id),
		named(id, name) {
			db.prepare("DELETE FROM pending_names WHERE id=? AND EXISTS(SELECT 1 FROM machines WHERE id=? AND name=?)").run(id, id, name);
		},
		revoke(id) {
			db.prepare("UPDATE machines SET revoked=1,digest=NULL,name=NULL WHERE id=?").run(id);
			db.prepare("DELETE FROM pending_names WHERE id=?").run(id);
			online.get(id)?.terminate();
			return { ok: true };
		},
		events: () => db.prepare("SELECT * FROM events ORDER BY seq DESC LIMIT 200").all(),
	};
}
