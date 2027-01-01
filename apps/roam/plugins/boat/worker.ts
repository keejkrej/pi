// Resolve the agent's Work permission before using a machine, including a connection kept from a previous call.
import { type Context, contribute, defineFacet, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { Connection, chord, connectionFetch, openProcess, remoteUploadsDir } from "@earendil-works/pi-roam/v1/worker";
import { MachineEnvs } from "@earendil-works/pi-roam/v1/worker/environments";
import { thingHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import { Target, workConnection } from "./bridge.ts";
import { Device } from "./contract.ts";
import { boat } from "./plugin.ts";
import { hostedEnvironment } from "./shell.ts";

export default defineFacet((host, self) => {
	thingHarness(self, Device);
	contribute(host, boat.id("envs"), (part) => {
		const connections = part.open(
			async () =>
				new Map<string, { id: string; connection: Connection; http: ReturnType<typeof connectionFetch> }>(),
			(pool) => {
				for (const { http, connection } of pool.values()) {
					http.close();
					connection.close();
				}
			},
		);
		async function get(machine: MachineId, workspace: WorkspaceId, context: Context) {
			const id = await chord(async (ctx) => (await ctx.get(Target, { machine, workspace })).id(ctx), context);
			// Only a worker resolving an authorized execution environment can trigger automatic wake.
			if (id === process.env.PI_BOAT_MACHINE) {
				const response = await fetch(`http://127.0.0.1:${process.env.PI_BRIDGE_PORT}/wake`, {
					method: "POST",
					headers: { authorization: `Bearer ${process.env.PI_BRIDGE_SECRET}` },
					signal: context.abortSignal,
				});
				if (!response.ok) throw Error("Boat could not resume. Check the sandbox and the hub's scoped Boat key.");
			}
			const kept = connections.value.get(id);
			if (kept) return kept;
			const connection = workConnection(id, Connection);
			const opened = { id, connection, http: connectionFetch(connection) };
			connections.value.set(id, opened);
			return opened;
		}
		part.contribute(MachineEnvs, [
			{
				kind: Device.name,
				env: async (machine, workspace, location, ctx) => {
					const { id, connection } = await get(machine, workspace, ctx);
					return hostedEnvironment(id, connection, `pi.boat:${machine}`, location.folder);
				},
				process: async (machine, workspace, location, options, ctx) =>
					openProcess((await get(machine, workspace, ctx)).connection, { ...options, cwd: location.folder }),
				fetch: async (machine, workspace, input, init, ctx) =>
					(await get(machine, workspace, ctx)).http.fetch(input, init),
				uploads: async (machine, workspace, ctx) =>
					remoteUploadsDir(await (await get(machine, workspace, ctx)).connection.info(ctx.abortSignal)),
			},
		]);
	});
});
