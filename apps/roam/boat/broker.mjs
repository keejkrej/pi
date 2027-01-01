// Authenticated outbound control socket per machine. Each pi-env connection uses its own short-lived data socket.
import { randomUUID } from "node:crypto";
import { gateway, hash, owner, secret } from "./gateway.mjs";
import { DatabaseSync } from "node:sqlite";
import { WebSocketServer } from "ws";
import { frames } from "./audit.mjs";
export { secret };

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
	function disconnect(id) {
		const host = online.get(id);
		if (!host) return;
		online.delete(id);
		for (const slot of slots.values()) if (slot.id === id) slot.socket.terminate();
		log.run(Date.now(), id, null, null, "offline", 0);
		host.terminate();
	}
	const auth = gateway(db, disconnect);
	function register(id, socket, native) {
		socket.native = native;
		online.set(id, socket);
		lifecycle.connected(id);
		log.run(Date.now(), id, null, null, "online", 0);
		socket.once("close", () => {
			if (online.get(id) === socket) disconnect(id);
		});
		if (!native) return socket.send("ready");
		socket.on("message", (data, binary) => {
			try {
				if (binary || data.length > 16384) throw Error();
				const msg = JSON.parse(data.toString());
				if (msg.type === "ping") socket.send(JSON.stringify({ version: 2, type: "pong" }));
				if (msg.type === "connection_close") {
					const slot = slots.get(msg.connection_id);
					if (slot?.id === id) slot.socket.terminate();
				}
			} catch {
				socket.terminate();
			}
		});
	}
	function attach(socket, id, channel) {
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
		if (slot.token) socket.send(JSON.stringify({ type: "pi-env", token: slot.token }));
		slot.socket.send("ready");
		if (!slot.token) socket.send("ready");
	}
	function upgradeAgent(req, socket, head) {
		const reject = (status, body = "") =>
			socket.end(
				"HTTP/1.1 " +
					status +
					"\r\nConnection: close\r\nContent-Type: application/json\r\nContent-Length: " +
					body.length +
					"\r\n\r\n" +
					body,
			);
		const grant = auth.authorize(req);
		if (!grant) return reject("401 Unauthorized", '{"error":{"code":"invalid_token"}}');
		const { id, channel, replace } = grant;
		if (channel) {
			const slot = slots.get(channel);
			if (!slot?.token || slot.active || slot.id !== id || slot.host !== online.get(id)) return reject("404 Not Found");
		} else if (online.has(id) && !replace) return reject("409 Conflict");
		sockets.handleUpgrade(req, socket, head, (ws) => {
			ws.on("error", () => ws.terminate());
			ws.on("pong", () => {
				ws.waiting = false;
			});
			if (channel) return attach(ws, id, channel);
			const previous = online.get(id);
			if (previous) {
				previous.close(1012, "Server host replaced");
				for (const slot of slots.values()) if (slot.id === id) slot.socket.terminate();
			}
			register(id, ws, true);
		});
	}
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
					const channel = agent.native ? randomUUID() : secret();
					const deadline = setTimeout(() => socket.terminate(), 15000);
					slots.set(channel, { id, socket, deadline, host: agent, token: agent.native ? token : undefined });
					socket.once("close", () => {
						clearTimeout(deadline);
						slots.delete(channel);
					});
					agent.send(
						JSON.stringify(
							agent.native
								? { version: 2, type: "connection_open", connection_id: channel, kind: "ws", principal: owner }
								: { channel, token },
						),
					);
					return;
				}
				if (auth.registered(id) || row.digest !== hash(key)) throw Error();
				if (channel) return attach(socket, id, channel);
				if (online.has(id)) throw Error();
				register(id, socket, false);
			} catch {
				socket.terminate();
			}
		});
	}
	return {
		node: auth.node,
		oauth: auth.oauth,
		pair: auth.pair,
		upgradeAgent,
		close() {
			clearInterval(heartbeat);
			for (const socket of sockets.clients) socket.terminate();
			sockets.close();
			for (const id of online.keys()) disconnect(id);
			db.close();
		},
		upgrade: (req, socket, head, local) => sockets.handleUpgrade(req, socket, head, (s) => accept(s, local)),
		authenticated(id, key) {
			if (typeof id !== "string" || typeof key !== "string" || !online.has(id)) return false;
			return db.prepare("SELECT digest FROM machines WHERE id=? AND revoked=0").get(id)?.digest === hash(key);
		},
		list: () =>
			db
				.prepare("SELECT id,name FROM machines WHERE revoked=0")
				.all()
				.map((row) => ({
					...row,
					online: online.has(row.id),
					transport: auth.registered(row.id) ? "pi-env" : "relay",
				})),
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
		pending: () =>
			db
				.prepare("SELECT id FROM pending_names")
				.all()
				.map(({ id }) => id),
		named(id, name) {
			db.prepare("DELETE FROM pending_names WHERE id=? AND EXISTS(SELECT 1 FROM machines WHERE id=? AND name=?)").run(
				id,
				id,
				name,
			);
		},
		revoke(id) {
			db.prepare("UPDATE machines SET revoked=1,digest=NULL,name=NULL WHERE id=?").run(id);
			db.prepare("DELETE FROM pending_names WHERE id=?").run(id);
			auth.forget(id);
			disconnect(id);
			return { ok: true };
		},
		events: () => db.prepare("SELECT * FROM events ORDER BY seq DESC LIMIT 200").all(),
	};
}
