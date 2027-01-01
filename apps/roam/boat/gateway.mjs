// The machine side of Radius. Only an authenticated hub owner can issue an enrollment code.
import { createHash, randomBytes, randomUUID } from "node:crypto";

export const secret = () => randomBytes(32).toString("hex");
export const hash = (value) => createHash("sha256").update(value).digest("hex");
export const owner = { kind: "user", id: "owner", organization_id: "personal" };
const lifetime = 3600;

export function gateway(db, disconnect) {
	db.exec(`CREATE TABLE IF NOT EXISTS runtimes(machine TEXT PRIMARY KEY,node TEXT);
 CREATE TABLE IF NOT EXISTS pairing(machine TEXT PRIMARY KEY, digest TEXT UNIQUE, expires INTEGER,node TEXT);
	CREATE TABLE IF NOT EXISTS grants(machine TEXT PRIMARY KEY, server TEXT UNIQUE, refresh TEXT UNIQUE, access TEXT UNIQUE, expires INTEGER);`);
	const active = db.prepare("SELECT id FROM machines WHERE id=? AND revoked=0");
	const registered = db.prepare("SELECT server FROM grants WHERE machine=?");
	const forget = (id) => {
		db.prepare("DELETE FROM grants WHERE machine=?").run(id);
		db.prepare("DELETE FROM runtimes WHERE machine=?").run(id);
		db.prepare("DELETE FROM pairing WHERE machine=?").run(id);
	};
	function pair(id, node = "node") {
		if (typeof node !== "string" || !node || node.length > 1024 || node.includes("\0"))
			throw Error("Invalid Node path");
		if (!active.get(id)) throw Error("Unknown machine");
		const code = secret().toUpperCase();
		db.prepare("DELETE FROM pairing WHERE expires<=?").run(Date.now());
		db.prepare("INSERT OR REPLACE INTO pairing VALUES(?,?,?,?)").run(id, hash(code), Date.now() + 600000, node);
		return { id, code };
	}
	function exchange(form) {
		if (form.client_id !== "pi-env") return { error: "invalid_client" };
		const access = secret();
		const issued = { access_token: access, token_type: "Bearer", expires_in: lifetime, scope: "host offline_access" };
		const expiry = Date.now() + lifetime * 1000;
		if (form.grant_type === "refresh_token") {
			// A lost refresh response must not strand a machine. The revocable grant survives access-token renewal.
			const changed = db
				.prepare("UPDATE grants SET access=?,expires=? WHERE refresh=?")
				.run(hash(access), expiry, hash(form.refresh_token ?? ""));
			return changed.changes ? issued : { error: "invalid_grant" };
		}
		if (form.grant_type !== "urn:radius:params:oauth:grant-type:enrollment_code")
			return { error: "unsupported_grant_type" };
		const row = db
			.prepare("SELECT machine,node FROM pairing WHERE digest=? AND expires>?")
			.get(hash(form.code ?? ""), Date.now());
		if (!row || !active.get(row.machine)) return { error: "invalid_grant" };
		const id = row.machine;
		const server = registered.get(id)?.server ?? randomUUID();
		const refresh = secret();
		db.exec("BEGIN IMMEDIATE");
		try {
			forget(id);
			db.prepare("INSERT OR REPLACE INTO runtimes VALUES(?,?)").run(id, row.node);
			db.prepare("INSERT INTO grants VALUES(?,?,?,?,?)").run(id, server, hash(refresh), hash(access), expiry);
			db.exec("COMMIT");
		} catch (error) {
			db.exec("ROLLBACK");
			throw error;
		}
		disconnect(id);
		return {
			...issued,
			refresh_token: refresh,
			server_id: server,
			organization_id: owner.organization_id,
			principal_id: owner.id,
		};
	}
	async function oauth(req, res) {
		res.setHeader("cache-control", "no-store");
		res.setHeader("content-type", "application/json");
		if (req.method !== "POST") return res.writeHead(405).end();
		try {
			let raw = "";
			for await (const part of req) {
				raw += part;
				if (raw.length > 8192) return res.writeHead(413).end();
			}
			const form = Object.fromEntries(new URLSearchParams(raw));
			if (req.url === "/v1/oauth/revoke") {
				if (form.client_id !== "pi-env") return res.writeHead(401).end();
				const digest = hash(form.token ?? "");
				const grant = db.prepare("SELECT machine FROM grants WHERE refresh=?").get(digest);
				if (grant) {
					forget(grant.machine);
					db.prepare("UPDATE machines SET digest=NULL WHERE id=?").run(grant.machine);
					disconnect(grant.machine);
				}
				return res.end("{}");
			}
			const result = exchange(form);
			res.writeHead(result.error ? 400 : 200).end(JSON.stringify(result));
		} catch {
			res.writeHead(400).end('{"error":"invalid_request"}');
		}
	}
	function authorize(req) {
		const url = new URL(req.url, "http://localhost");
		const route = /^\/v1\/servers\/([a-f0-9-]{36})\/(?:connect|channels\/([a-f0-9-]{36}))$/.exec(url.pathname);
		const bearer = /^Bearer ([a-f0-9]{64})$/.exec(req.headers.authorization ?? "");
		if (!route || !bearer || req.headers.origin) return;
		const protocol = route[2] ? "pi-server.channel.v1" : "pi-server.host.v5";
		if (req.headers["sec-websocket-protocol"] !== protocol) return;
		const grant = db
			.prepare("SELECT machine FROM grants WHERE server=? AND access=? AND expires>?")
			.get(route[1], hash(bearer[1]), Date.now());
		if (grant) return { id: grant.machine, channel: route[2], replace: url.searchParams.get("replace") === "1" };
	}
	return {
		node: (id) => db.prepare("SELECT node FROM runtimes WHERE machine=?").get(id)?.node ?? "node",
		pair,
		oauth,
		authorize,
		forget,
		registered: (id) => Boolean(registered.get(id)),
	};
}
