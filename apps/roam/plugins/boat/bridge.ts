// Each pi-env connection uses an independent binary WebSocket, including reconnects after transport loss.
import { method, obj, Server, str, WorkspaceId } from "@earendil-works/pi-roam/v1";
import { MachineId } from "@earendil-works/pi-roam/v1/environments";
import type { Connection, Transport } from "@earendil-works/pi-roam/v1/worker";
import { boat } from "./plugin.ts";

export const Target = boat.remote("target", {
	version: 1,
	params: { workspace: WorkspaceId, machine: MachineId },
	hostAddress: () => Server(),
	admission: obj({}),
	methods: { id: method(undefined, str()) },
});
type Bridge = NodeJS.ProcessEnv;
function options(id: string, bridge: Bridge, path: string): ConstructorParameters<typeof Connection>[0] {
	return {
		transport: (token, events, signal) =>
			new Promise<Transport>((resolve, reject) => {
				signal.throwIfAborted();
				const socket = new WebSocket(`ws://127.0.0.1:${bridge.PI_BRIDGE_PORT}${path}`);
				socket.binaryType = "arraybuffer";
				const close = () => socket.close();
				signal.addEventListener("abort", close, { once: true });
				socket.onopen = () => socket.send(JSON.stringify({ id, key: bridge.PI_BRIDGE_SECRET, token }));
				let ready = false;
				socket.onmessage = ({ data }) => {
					if (!ready && data === "ready") {
						ready = true;
						resolve({ write: (bytes) => socket.send(new Uint8Array(bytes)), close });
					} else if (ready && data instanceof ArrayBuffer) events.data(new Uint8Array(data));
					else close();
				};
				socket.onerror = () => reject(Error("Relay unavailable"));
				socket.onclose = () => {
					signal.removeEventListener("abort", close);
					if (ready) events.end("Relay disconnected");
					else reject(Error("Machine is offline"));
				};
			}),
	};
}

export function connect(id: string, Client: typeof Connection, bridge: Bridge = process.env) {
	return new Client(options(id, bridge, "/"));
}

// The command channel belongs to the hub. Dropping a machine connection invalidates its file handles,
// but must not end a command the hub can still follow.
export function workConnection(
	id: string,
	Client: typeof Connection,
	bridge: Bridge = process.env,
	job?: { roamJob: string; session: string; conversation: number; mode: "launch" | "recover" },
): Connection {
	class WorkConnection extends Client {
		readonly #commands = new Client(options(id, bridge, "/jobs"));
		override request(...args: Parameters<Connection["request"]>) {
			if (args[0] === "roamJob") return this.#commands.request(...args);
			if (args[0] !== "exec") return super.request(...args);
			if (job?.mode === "recover") return this.#commands.request("roamJob", { ...job, action: "recover" }, args[2]);
			return this.#commands.request("exec", job ? { ...args[1], ...job } : args[1], args[2]);
		}
		override kill(request: number, session: number) {
			this.#commands.kill(request, session);
		}
		override async close() {
			await Promise.all([this.#commands.close(), super.close()]);
		}
	}
	return new WorkConnection(options(id, bridge, "/"));
}
