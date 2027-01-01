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
export function connect(id: string, Client: typeof Connection, bridge: NodeJS.ProcessEnv = process.env) {
	return new Client({
		transport: (token, events, signal) =>
			new Promise<Transport>((resolve, reject) => {
				signal.throwIfAborted();
				const socket = new WebSocket(`ws://127.0.0.1:${bridge.PI_BRIDGE_PORT}`);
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
	});
}
