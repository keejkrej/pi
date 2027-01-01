// The hub owns enrollment. Only its local bridge can list enrolled machines or open pi-env channels.
import { allow, constant, contribute, defineFacet, deny, reportError, sleep } from "@earendil-works/pi-roam/v1";
import {
	admitOwner,
	Connection,
	callerOfPrincipal,
	connectionFetch,
	givesTo,
	makeThing,
	placedFolder,
	RemoteExecutionEnv,
	remoteUploadsDir,
	Things,
	thingServer,
} from "@earendil-works/pi-roam/v1/server";
import {
	keptTerminals,
	MachineConnections,
	MachineHosts,
	machineAvailable,
	machineGone,
	machineHome,
	machineStatus,
	reconnectMachine,
} from "@earendil-works/pi-roam/v1/server/environments";
import { connect, Target } from "./bridge.ts";
import { BoatPower, Device, GitHubSetup } from "./contract.ts";
import { boat } from "./plugin.ts";

export default defineFacet((host) => {
	const devices = new Map<string, string>();
	const port = process.env.PI_BRIDGE_PORT;
	host.serve(
		GitHubSetup,
		() => ({
			ticket: async (_args, ctx) => {
				if (!port) throw Error("The Railway hub is not connected");
				const response = await fetch(`http://127.0.0.1:${port}/github`, {
					method: "POST",
					headers: { authorization: `Bearer ${process.env.PI_BRIDGE_SECRET}` },
					signal: ctx.abortSignal,
				});
				if (!response.ok) throw Error("Could not start GitHub setup");
				return response.text();
			},
		}),
		{ admit: admitOwner, untraced: true },
	);
	host.serve(
		BoatPower,
		() => ({
			wake: async (_args, ctx) => {
				const answer = await fetch(`http://127.0.0.1:${port}/wake`, {
					method: "POST",
					headers: { authorization: `Bearer ${process.env.PI_BRIDGE_SECRET}` },
					signal: ctx.abortSignal,
				});
				if (!answer.ok) throw Error("Unable to wake Boat. Check the sandbox and the Railway service key.");
				return null;
			},
		}),
		{ admit: admitOwner },
	);
	function device(machine: string) {
		const id = devices.get(machine);
		if (!id) throw Error("Machine is not enrolled");
		return id;
	}
	thingServer(host, Device, {
		implement: ({ thing, self }) => ({ status: machineStatus(self, thing) }),
		deleted: (machine, ctx) => machineGone(machine, ctx),
	});
	host.serve(Target, ({ machine }) => ({ id: async () => device(machine) }), {
		admit: ({ workspace, machine }, principal, self) => {
			const caller = callerOfPrincipal(principal);
			if (caller.kind !== "agent") return constant(deny("Only a session agent may connect"));
			return self.derive([givesTo(self, workspace, caller)], ([answers]) => {
				const answer = Object.hasOwn(answers, machine) ? answers[machine] : undefined;
				return answer?.kind === Device.name && machineAvailable(caller, answer)
					? allow({})
					: deny("No Work permission on device");
			});
		},
	});
	contribute(host, boat.id("connector"), (self) => {
		const things = self.get(Things, {});
		const keep = self.registry(MachineConnections);
		const registered = new Map<string, { machine: Parameters<typeof machineGone>[0]; online: boolean }>();
		if (port)
			self.onLive(async (ctx) => {
				while (!ctx.abortSignal?.aborted) {
					try {
						const response = await fetch(`http://127.0.0.1:${port}/machines`, {
							headers: { authorization: `Bearer ${process.env.PI_BRIDGE_SECRET}` },
							signal: ctx.abortSignal,
						});
						if (!response.ok) throw Error("Unavailable machine registry");
						const rows = (await response.json()) as {
							id: string;
							name: string;
							online: boolean;
							rename: boolean;
						}[];
						const workspace = await things.pi({}, ctx);
						const by = { kind: "person", person: await things.owner({}, ctx) } as const;
						for (const [id, entry] of registered) {
							if (rows.some((row) => row.id === id)) continue;
							devices.delete(entry.machine);
							registered.delete(id);
							await reconnectMachine(entry.machine, ctx);
							await machineHome(workspace, entry.machine, ctx).catch(() => null);
						}
						for (const { id, name, online, rename } of rows) {
							let current = registered.get(id);
							if (!current) {
								const { thing } = await makeThing(
									things,
									Device,
									{ workspace, name, input: {}, by, key: id },
									ctx,
								);
								devices.set(thing, id);
								current = { machine: thing, online: !online };
								registered.set(id, current);
							}
							if (rename) {
								const thing = current.machine;
								if ((await things.nameOf({ thing }, ctx)) !== name) await things.rename({ thing, name }, ctx);
								const query = new URLSearchParams({ id, name });
								const ack = await fetch(`http://127.0.0.1:${port}/named?${query}`, {
									method: "POST",
									headers: { authorization: `Bearer ${process.env.PI_BRIDGE_SECRET}` },
									signal: ctx.abortSignal,
								});
								if (!ack.ok) throw Error("Unable to confirm machine rename");
							}
							// The picker remembers failed connections until the next successful reach. Recheck on relay transitions.
							if (current.online !== online) {
								await reconnectMachine(current.machine, ctx);
								current.online = online;
							} else if ((keep.value.status(current.machine) === "ready") === online) continue;
							await machineHome(workspace, current.machine, ctx).catch(() => null);
						}
					} catch (error) {
						if (!ctx.abortSignal?.aborted) reportError("boat: sync", error, ctx);
					}
					try {
						await sleep(5000, ctx);
					} catch (error) {
						if (!ctx.abortSignal?.aborted) throw error;
					}
				}
			});
		self.contribute(MachineHosts, {
			kind: Device.name,
			connect: async (machine, ctx) => {
				const connection = connect(device(machine), Connection);
				try {
					const info = await connection.info(ctx.abortSignal);
					const env = new RemoteExecutionEnv({ connection, id: `pi.boat:${machine}`, cwd: "/" });
					const home = await placedFolder(env, info.home, ctx);
					if (!home.ok) throw home.error;
					const http = connectionFetch(connection);
					return {
						host: {
							env,
							hidden: [],
							platform: info.os === "windows" ? "windows" : "posix",
							home: home.value,
							uploads: remoteUploadsDir(info),
							terminals: keptTerminals(connection),
							fetch: http.fetch,
						},
						close: () => {
							http.close();
							connection.close();
						},
					};
				} catch (error) {
					connection.close();
					throw error;
				}
			},
		});
	});
});
