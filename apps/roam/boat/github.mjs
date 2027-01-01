// Private GitHub App registration and repository grants for one personal hub.
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const nonce = () => randomBytes(32).toString("hex");
const repoName = /^[a-zA-Z0-9][a-zA-Z0-9-]{0,38}\/[a-zA-Z0-9_.-]{1,100}$/;
const path = "/_boat/github";
const escape = (text) =>
	String(text).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
const helper = readFileSync(new URL("./git-helper.mjs", import.meta.url), "base64");
const encoded = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
function jwt(app) {
	const now = Math.floor(Date.now() / 1000);
	const data = encoded({ alg: "RS256", typ: "JWT" }) + "." + encoded({ iat: now - 60, exp: now + 300, iss: app.id });
	return data + "." + sign("RSA-SHA256", Buffer.from(data), app.pem).toString("base64url");
}

export function github({ dir, domain, admin, machines, connect, request = fetch }) {
	const db = new DatabaseSync(join(dir, "github.sqlite"));
	db.exec(
		"CREATE TABLE IF NOT EXISTS app(id INTEGER PRIMARY KEY CHECK(id=1), sealed BLOB); CREATE TABLE IF NOT EXISTS grants(machine TEXT,repo TEXT,access TEXT,PRIMARY KEY(machine,repo))",
	);
	const key = hkdfSync("sha256", admin, Buffer.from("pi-roam"), Buffer.from("github-private-key"), 32);
	function save(app) {
		const iv = randomBytes(12);
		const cipher = createCipheriv("aes-256-gcm", key, iv);
		const encrypted = Buffer.concat([cipher.update(JSON.stringify(app), "utf8"), cipher.final()]);
		db.prepare("INSERT INTO app VALUES(1,?)").run(Buffer.concat([iv, cipher.getAuthTag(), encrypted]));
	}
	function load() {
		const row = db.prepare("SELECT sealed FROM app WHERE id=1").get();
		if (!row) return;
		const data = Buffer.from(row.sealed);
		const cipher = createDecipheriv("aes-256-gcm", key, data.subarray(0, 12));
		cipher.setAuthTag(data.subarray(12, 28));
		return JSON.parse(Buffer.concat([cipher.update(data.subarray(28)), cipher.final()]).toString("utf8"));
	}
	async function api(route, auth, body) {
		const result = await request("https://api.github.com" + route, {
			method: body ? "POST" : "GET",
			redirect: "error",
			signal: AbortSignal.timeout(20000),
			headers: {
				"user-agent": "pi-roam-hub",
				accept: "application/vnd.github+json",
				"content-type": "application/json",
				...(auth ? { authorization: "Bearer " + auth } : {}),
			},
			body: body ? JSON.stringify(body) : undefined,
		});
		if (!result.ok) throw Error("GitHub request refused: " + result.status);
		return result.json();
	}
	async function credential(machine, repo) {
		const grant = db.prepare("SELECT access FROM grants WHERE machine=? AND repo=?").get(machine, repo);
		if (!grant || !validRepo(repo)) throw Error("Not approved");
		const app = load();
		const auth = jwt(app);
		const installation = await api("/repos/" + repo + "/installation", auth);
		const result = await api("/app/installations/" + installation.id + "/access_tokens", auth, {
			repositories: [repo.split("/")[1]],
			permissions: { contents: grant.access },
		});
		return result.token;
	}
	async function repositories(app) {
		const auth = jwt(app);
		const installations = await api("/app/installations", auth);
		const repos = [];
		for (const installation of installations) {
			if (installation.suspended_at) continue;
			const { token } = await api("/app/installations/" + installation.id + "/access_tokens", auth, {
				permissions: { metadata: "read" },
			});
			try {
				for (let page = 1; page <= 50; page++) {
					const { repositories } = await api("/installation/repositories?per_page=100&page=" + page, token);
					for (const repo of repositories)
						if (validRepo(repo.full_name))
							repos.push({ name: repo.full_name, write: installation.permissions.contents === "write" });
					if (repositories.length < 100) break;
				}
			} finally {
				await request("https://api.github.com/installation/token", {
					method: "DELETE",
					headers: { authorization: "Bearer " + token, "user-agent": "pi-roam-hub" },
					redirect: "error",
					signal: AbortSignal.timeout(5000),
				}).catch(() => {});
			}
		}
		return repos;
	}
	const tickets = new Map(),
		sessions = new Map();
	function ticket() {
		for (const store of [tickets, sessions])
			for (const [id, item] of store) if (item.expires < Date.now()) store.delete(id);
		const value = nonce();
		tickets.set(value, { expires: Date.now() + 60000 });
		return value;
	}
	const boat = () => machines.list().find((row) => row.name === "Boat");
	async function handle(req, res, host = domain) {
		const origin = "https://" + host;
		res.setHeader("cache-control", "no-store");
		res.setHeader("referrer-policy", "no-referrer");
		res.setHeader(
			"content-security-policy",
			"default-src 'none'; style-src 'unsafe-inline'; form-action 'self' https://github.com; frame-ancestors 'none'; base-uri 'none'",
		);
		res.setHeader("x-content-type-options", "nosniff");
		const redirect = (location) => res.writeHead(303, { location }).end();
		const deny = () => res.writeHead(403).end();
		const page = (body, status = 200) =>
			res.writeHead(status, { "content-type": "text/html; charset=utf-8" }).end(view(body));
		try {
			const url = new URL(req.url, origin);
			const post = req.method === "POST";
			const bearer = req.headers.authorization?.match(/^Bearer ([0-9a-f]{64})$/)?.[1];
			if (post && url.pathname === path + "/credential") {
				const { id, repo } = JSON.parse(await read(req));
				if (!bearer || !validRepo(repo) || !machines.authenticated(id, bearer) || boat()?.id !== id) return deny();
				const token = await credential(id, repo);
				return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ token }));
			}
			if (post && req.headers.origin !== origin) return deny();
			if (post && url.pathname === path + "/open") {
				const token = tickets.get(bearer);
				if (!token || !tickets.delete(bearer) || token.expires < Date.now()) return deny();
				const id = nonce();
				sessions.set(id, { origin, expires: Date.now() + 900000 });
				return res
					.writeHead(204, {
						"set-cookie": "__Host-roam-git=" + id + "; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=900",
					})
					.end();
			}
			const id = req.headers.cookie?.match(/(?:^|; *)__Host-roam-git=([0-9a-f]{64})(?:;|$)/)?.[1];
			const session = sessions.get(id);
			if (!session || session.origin !== origin || session.expires < Date.now())
				return page(
					"<h1>Open your profile</h1><p>Choose Connect GitHub in your Pi Roam profile to start a new setup session.</p>",
					403,
				);
			const app = load();
			if (!app && !post && url.pathname === path + "/callback") {
				const code = url.searchParams.get("code");
				if (
					!session.state ||
					session.state !== url.searchParams.get("state") ||
					!/^[a-zA-Z0-9_-]{1,256}$/.test(code ?? "")
				)
					return deny();
				delete session.state;
				const { id, slug, pem } = await api("/app-manifests/" + code + "/conversions", null, {});
				if (!Number.isSafeInteger(id) || !/^[-a-z0-9]+$/.test(slug) || !pem) throw Error("Invalid app");
				save({ id, slug, pem });
				return redirect("https://github.com/apps/" + slug + "/installations/new");
			}
			if (url.pathname !== path) return deny();
			if (!app) {
				if (post) return deny();
				session.state = nonce();
				const manifest = {
					name: "Roam " + nonce().slice(0, 10),
					url: origin,
					hook_attributes: { active: false },
					redirect_url: origin + path + "/callback",
					setup_url: origin + path,
					setup_on_update: true,
					public: false,
					default_permissions: { contents: "read" },
				};
				const form = (permission) =>
					'<form method="post" action="https://github.com/settings/apps/new?state=' +
					session.state +
					'"><input type="hidden" name="manifest" value="' +
					escape(JSON.stringify({ ...manifest, default_permissions: { contents: permission } })) +
					'"><button class="' +
					permission +
					'">' +
					(permission === "read" ? "Connect GitHub" : "Enable optional push access") +
					"</button></form>";
				return page(
					"<h1>Connect GitHub</h1><p>Create a private GitHub App, then choose <b>Only select repositories</b> on GitHub. Railway stores the app key. Boat receives temporary access only for repositories you approve here.</p><section><h2>Read only</h2><p>Clone and fetch on Boat. Your Windows login stays on Windows.</p>" +
						form("read") +
						"</section><section><h2>Read and write</h2><p>Allow the app to push. Boat still starts read only for each repository until you choose write access.</p>" +
						form("write") +
						"</section>",
				);
			}
			const machine = boat();
			if (post) {
				const data = new URLSearchParams(await read(req));
				const repo = data.get("repo"),
					access = data.get("access");
				if (!machine || !validRepo(repo) || data.get("machine") !== machine.id) return deny();
				if (access === "revoke") {
					db.prepare("DELETE FROM grants WHERE machine=? AND repo=?").run(machine.id, repo);
					return redirect(path);
				}
				if (!machine.online) return page("<h1>Boat is offline</h1><p>Resume your sandbox and try again.</p>", 409);
				const available = (await repositories(app)).find((row) => row.name === repo);
				if (!available || !(access === "read" || (access === "write" && available.write))) return deny();
				db.prepare("INSERT OR REPLACE INTO grants VALUES(?,?,?)").run(machine.id, repo, access);
				try {
					await clone(connect(machine.id), repo);
				} catch {
					db.prepare("DELETE FROM grants WHERE machine=? AND repo=? AND access=?").run(machine.id, repo, access);
					return page(
						'<h1>Checkout failed</h1><p>Check Boat connectivity, repo permissions and the existing folder. No files were removed. The hub has withdrawn access.</p><a href="' +
							path +
							'">Back to GitHub</a>',
						502,
					);
				}
				return page(
					"<h1>Repository ready</h1><p>In Roam choose New project, then Boat. Select this folder.</p><code>/home/user/repos/" +
						escape(repo) +
						'</code><p><a href="' +
						path +
						'">Manage repositories</a></p>',
				);
			}
			// Never trust the installation id in the setup URL. Discover installations with the app JWT.
			const repos = await repositories(app);
			const grants = db.prepare("SELECT repo,access FROM grants WHERE machine=?").all(machine?.id ?? "");
			for (const grant of grants)
				if (!repos.some((r) => r.name === grant.repo)) repos.push({ name: grant.repo, removed: true });
			const rows = repos
				.map(({ name, write, removed }) => {
					const grant = grants.find((g) => g.repo === name);
					const approved = grant ? "Boat access · " + grant.access : "No Boat access";
					const controls =
						machine?.online && !removed
							? '<button name="access" value="read">Clone / read</button>' +
								(write ? '<button class="write" name="access" value="write">Allow push</button>' : "")
							: "";
					return (
						"<section><h2>" +
						escape(name) +
						"</h2><p>" +
						approved +
						'</p><form method="post" action="' +
						path +
						'"><input type="hidden" name="machine" value="' +
						escape(machine?.id ?? "") +
						'"><input type="hidden" name="repo" value="' +
						escape(name) +
						'">' +
						controls +
						(grant ? '<button class="write" name="access" value="revoke">Revoke</button>' : "") +
						"</form></section>"
					);
				})
				.join("");
			return page(
				"<h1>GitHub repositories</h1><p>" +
					(machine?.online
						? "Boat is online. Each checkout lives under <code>/home/user/repos</code>."
						: "Boat is offline. Resume the sandbox to clone.") +
					' All sessions on this shared machine can use its grants. Revoking stops new tokens. Existing tokens can last up to an hour and files remain on disk.</p><p><a href="https://github.com/apps/' +
					app.slug +
					'/installations/new">Install app</a> · <a href="https://github.com/settings/installations">Manage access on GitHub</a> · <a href="' +
					path +
					'">Refresh</a></p>' +
					(rows || "<p>No repositories connected yet. Install the app and select repositories.</p>"),
			);
		} catch {
			return page(
				'<h1>GitHub is unavailable</h1><p>Check the app installation and permissions, then try again.</p><a href="' +
					path +
					'">Retry</a>',
				502,
			);
		}
	}
	return { ticket, handle, close: () => db.close() };
}

function validRepo(name) {
	return typeof name === "string" && repoName.test(name) && ![".", ".."].includes(name.split("/")[1]);
}
async function read(req) {
	let raw = "";
	for await (const chunk of req) {
		raw += chunk;
		if (raw.length > 4096) throw Error("Body too large");
	}
	return raw;
}

// No token in the URL, command, Git config or relay audit log. The helper asks at Git's credential prompt.
async function clone(connection, repo) {
	const folder = "/home/user/repos/" + repo;
	const url = "https://github.com/" + repo + ".git";
	const helperPath = "/home/user/.roam-git.mjs";
	const script = [
		"set -eu",
		"umask 077",
		"mkdir -p /home/user/repos/" + repo.split("/")[0],
		"tmp=$(mktemp /home/user/.roam-git.XXXXXXXX)",
		"printf %s " + helper + ' | base64 -d > "$tmp"',
		'mv -f "$tmp" ' + helperPath,
		"if [ -e " +
			folder +
			' ]; then test "$(git -C ' +
			folder +
			' remote get-url origin)" = ' +
			url +
			"; else git -c credential.useHttpPath=true -c credential.helper= -c 'credential.helper=!node " +
			helperPath +
			"' clone -- " +
			url +
			" " +
			folder +
			"; fi",
		"cd " + folder,
		"git config --local credential.useHttpPath true",
		"git config --local --replace-all credential.helper ''",
		"git config --local --add credential.helper '!node " + helperPath + "'",
	].join("\n");
	try {
		const signal = AbortSignal.timeout(210000);
		const result = await connection.request(
			"exec",
			{
				argv: ["sh", "-c", script],
				env: { GIT_TERMINAL_PROMPT: "0" },
				inheritEnv: true,
				cwd: "/home/user",
				timeoutMs: 180000,
			},
			{ signal, onEvent: () => {} },
		);
		if (result.json.exitCode !== 0) throw Error("Git failed");
	} finally {
		await connection.close();
	}
}
function view(body) {
	return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>GitHub · Pi Roam</title>
 <style>body{margin:0;background:#191919;color:#fafafa;font:16px/1.5 system-ui}main{max-width:640px;margin:auto;padding:7vh 6vw}a{color:#f3c68b;text-underline-offset:4px}h1{font-size:clamp(28px,5vw,36px);letter-spacing:-.04em;margin:40px 0 0}h2{font-size:18px;margin:0}p{color:#bcbcbc}section{margin:16px 0;border:1px solid #444;border-radius:12px;padding:24px}button{background:#f3c68b;color:#181818;font:600 15px system-ui;border:1px solid transparent;border-radius:8px;padding:10px 16px;cursor:pointer;margin:4px 8px 0 0}button:hover{filter:brightness(1.1)}.write{color:#eee;border-color:#666;background:#2c2c2c}code,h2{overflow-wrap:anywhere}</style><main><a href="/?app=pi.coding.app">← Pi Roam</a>${body}</main></html>`;
}
