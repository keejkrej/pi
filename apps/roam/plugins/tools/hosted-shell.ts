// Bind one hosted bash task to one hub job, including after a worker restarts.
import { obj, oneOf, str } from "@earendil-works/pi-roam/v1";
import type { ExecutionEnv, Extension } from "@earendil-works/pi-roam/v1/worker";
import { defineTool } from "@earendil-works/pi-roam/v1/worker/harness";

type Tool = NonNullable<Extension["tools"]>[number];
type Hosted = ExecutionEnv & {
	manageJob?(
		job: string,
		session: string,
		conversation: number,
		action: "status" | "wait" | "cancel",
		signal?: AbortSignal,
	): Promise<string>;
	forJob?(
		id: string,
		session: string,
		conversation: number,
		mode: "launch" | "recover",
	): { env: ExecutionEnv; close(): Promise<void> };
};

export function hostedTools(tool: Tool, bridge: NodeJS.ProcessEnv, session: string): Tool[] {
	if (tool.name !== "bash" || bridge.PI_ROAM_MACHINE_KIND !== "pi.boat.device") return [tool];
	const control = defineTool({
		name: "shell_job",
		direct: true,
		description:
			"Inspect an interrupted bash job in this conversation. status returns the latest output, wait waits up to 30 seconds for completion, cancel requests termination. None launches a command. Inspect uncertain side effects before retrying.",
		parameters: obj({ job: str(), action: oneOf("status", "wait", "cancel") }),
		outputLimits: tool.outputLimits,
		async execute({ job, action }, api, context) {
			const target: Hosted | undefined = api.env;
			if (!target?.manageJob) throw Error("The original machine is required");
			const text = await target.manageJob(job, session, api.conversationId, action, context.abortSignal);
			return { output: [{ type: "text", text }] };
		},
	});
	return [hostedShell(tool, bridge, session), control];
}

function hostedShell(tool: Tool, bridge: NodeJS.ProcessEnv, session: string): Tool {
	return {
		...tool,
		replay: "safe",
		async execute(args, api, context) {
			const target: Hosted | undefined = api.env;
			if (!target?.forJob) throw Error("A registered machine is required for a hosted shell");
			// A park commits our identity before dispatch and gives Stop a durable cancellation hook.
			if (!api.wake)
				return {
					kind: "sleep",
					until: api.now(),
					checkpoint: { version: 2, job: crypto.randomUUID(), machine: target.id, cwd: target.cwd },
				};
			const saved = api.checkpoint;
			// Check the stored checkpoint before consulting a machine, including after a location change.
			if (
				!saved ||
				typeof saved !== "object" ||
				Array.isArray(saved) ||
				typeof saved.job !== "string" ||
				saved.machine !== target.id ||
				saved.cwd !== target.cwd
			) {
				throw Error("The original shell location changed. Check the original job before retrying.");
			}
			// The first attempt stores a unique claim before any dispatch. A recovered attempt
			// may only ask for evidence, even if the original request never reached the hub.
			const claim = crypto.randomUUID();
			const first = saved.version === 2 && (await api.memo("shell.launch", claim, context)) === claim;
			const bound = target.forJob(saved.job, session, api.conversationId, first ? "launch" : "recover");
			// Durable aborts an invocation both on shutdown and on Stop. Detach here. Only Stop
			// calls cancel below. The command's own timeout still travels to pi-env.
			const detach = () => {
				void bound.close();
			};
			context.abortSignal?.addEventListener("abort", detach, { once: true });
			try {
				context.abortSignal?.throwIfAborted();
				return await tool.execute(args, { ...api, env: bound.env }, context);
			} finally {
				context.abortSignal?.removeEventListener("abort", detach);
				await bound.close();
			}
		},
		async cancel(_args, api) {
			const saved = api.checkpoint;
			if (!saved || typeof saved !== "object" || Array.isArray(saved) || typeof saved.job !== "string") return;
			const response = await fetch(
				`http://127.0.0.1:${bridge.PI_BRIDGE_PORT}/cancel-job?id=${encodeURIComponent(saved.job)}`,
				{
					method: "POST",
					headers: { authorization: `Bearer ${bridge.PI_BRIDGE_SECRET}` },
					signal: AbortSignal.timeout(5000),
				},
			);
			if (!response.ok) throw Error("The hub could not record the stop request");
		},
	};
}
