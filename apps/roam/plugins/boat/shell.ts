// Fresh command channel per durable shell call. File operations still use the machine connection.
import { Connection, RemoteExecutionEnv } from "@earendil-works/pi-roam/v1/worker";
import { workConnection } from "./bridge.ts";

class JobEnv extends RemoteExecutionEnv {
	override exec(...[command, options, context]: Parameters<RemoteExecutionEnv["exec"]>) {
		// The folder was resolved when the session was placed. Avoid a fresh machine lookup for a
		// completed job. Keep all output frames for recovery, leaving display limits to Durable.
		return super.exec(
			command,
			{
				...options,
				cwd: options?.cwd === this.cwd ? undefined : options?.cwd,
				window: undefined,
			},
			context,
		);
	}
}

export function hostedEnvironment(
	machine: string,
	connection: Connection,
	id: string,
	cwd: string,
	bridge: NodeJS.ProcessEnv = process.env,
) {
	const env = new RemoteExecutionEnv({ connection, id, cwd });
	return Object.assign(env, {
		async manageJob(
			job: string,
			session: string,
			conversation: number,
			action: "status" | "wait" | "cancel",
			signal?: AbortSignal,
		) {
			const { json } = await connection.request(
				"roamJob",
				{ roamJob: job, session, conversation, action },
				{ signal },
			);
			if (typeof json.text !== "string") throw Error("Invalid job reply");
			return json.text;
		},
		forJob(roamJob: string, session: string, conversation: number, mode: "launch" | "recover") {
			const dedicated = workConnection(machine, Connection, bridge, { roamJob, session, conversation, mode });
			return { env: new JobEnv({ connection: dedicated, id, cwd }), close: () => dedicated.close() };
		},
	});
}
