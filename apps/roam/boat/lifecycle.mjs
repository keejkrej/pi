// Boat owns the deadline, so losing the hub never leaves the sandbox running indefinitely.
import { setTimeout as delay } from "node:timers/promises";
export function lifecycle({ machine, sandbox, key, online, request = fetch, now = Date.now }) {
	const enabled = Boolean(key && /^bx_[a-z0-9_-]+$/i.test(sandbox) && /^[a-f0-9]{32}$/.test(machine));
	const active = new Set();
	const base = "https://boat.dev/api/v1/sandboxes/" + sandbox;
	let waking,
		refreshing,
		lastRefresh = 0,
		lastUse = 0,
		ready = false;
	async function call(method, suffix = "", data) {
		const response = await request(base + suffix, {
			method,
			headers: { authorization: "Bearer " + key, "content-type": "application/json" },
			body: data ? JSON.stringify(data) : undefined,
			signal: AbortSignal.timeout(20000),
			redirect: "error",
		});
		if (!response.ok) throw Error("Boat " + method + " returned " + response.status);
		return response.json();
	}
	async function status() {
		const { sandbox: info } = await call("GET");
		if (info.id !== sandbox || !info.snapshots) throw Error("Boat needs automatic snapshots enabled");
		return info;
	}
	async function update() {
		const info = await status();
		if (!online() || !["idle", "running", "up"].includes(info.state)) return;
		await call("PATCH", "", { ttlSeconds: 900 });
		lastRefresh = now();
		ready = true;
	}
	function refresh() {
		if (!enabled || !online() || refreshing) return;
		refreshing = update()
			.catch((error) => console.error("Boat timer:", error.message))
			.finally(() => {
				refreshing = undefined;
			});
	}
	function activity() {
		lastUse = now();
		if (!ready || lastRefresh < lastUse - 60000) refresh();
	}
	async function resume() {
		const info = await status();
		if (["archived", "stopped"].includes(info.state)) {
			if (!info.snapshotAvailable) throw Error("Boat has no saved disk");
			await call("POST", "/resume", { ttlSeconds: 900 });
			console.log("Boat resume requested");
		}
		const end = now() + 120000;
		while (!online() && now() < end) await delay(600);
		if (!online()) throw Error("Timed out waiting for Boat relay");
		activity();
	}
	const timer = setInterval(() => {
		if (!enabled || !online()) return;
		if (active.size) lastUse = now();
		if (!ready || lastUse > lastRefresh) refresh();
	}, 60000);
	timer.unref();
	return {
		enabled,
		connected(id) {
			if (enabled && id === machine) {
				ready = false;
				activity();
			}
		},
		async wake(id) {
			if (!enabled || id !== machine) throw Error("No managed sandbox");
			if (online()) {
				activity();
				return;
			}
			waking ??= resume().finally(() => {
				waking = undefined;
			});
			await waking;
		},
		// Ignore keepalives, availability checks, history and file metadata reads.
		event(id, channel, request, op) {
			if (!enabled || id !== machine) return;
			const key = channel + "/" + request;
			if (["exec", "pty", "ptyAttach"].includes(op)) {
				active.add(key);
				activity();
			} else if (["result", "error", "cancel"].includes(op)) {
				if (active.delete(key)) activity();
			} else if (["write", "rename", "mkdir", "remove", "ptyWrite", "processWrite"].includes(op)) activity();
		},
		closed(channel) {
			for (const key of active) if (key.startsWith(channel + "/")) active.delete(key);
		},
		report() {
			return { enabled, online: online(), active: active.size, lastUse, lastRefresh, waking: Boolean(waking) };
		},
		close() {
			clearInterval(timer);
		},
	};
}
