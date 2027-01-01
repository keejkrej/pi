// End-to-end test fixture. No Railway, Boat or Radius account, user service or model is involved.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { createRegistry, defineExtension, Harness, ToolResultEntry } from "@earendil-works/pi-durable";
import { getOrThrow } from "@earendil-works/pi-durable/env";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { createBashTool, createWriteTool } from "@earendil-works/pi-durable/tools";
import { Connection, localDaemon, RemoteExecutionEnv } from "@earendil-works/pi-env";
import { connect, workConnection } from "../plugins/boat/bridge.ts";
import { hostedEnvironment } from "../plugins/boat/shell.ts";
import { hostedTools } from "../plugins/tools/hosted-shell.ts";
import { broker, secret } from "./broker.mjs";
import { jobs } from "./jobs.mjs";
import { lifecycle } from "./lifecycle.mjs";

const state = mkdtempSync(join(tmpdir(), "roam-test-"));
const key = secret();
const life = lifecycle({});
const registry = join(state, "machines.db");
const machines = broker(registry, key, life);
const { id } = machines.enroll("fixture");
const { code } = machines.pair(id, process.execPath);
const server = createServer((req, res) => {
	if (req.url.startsWith("/cancel-job?") && req.headers.authorization === "Bearer " + key) {
		commands.cancelTask(new URL(req.url, "http://localhost").searchParams.get("id"));
		return res.writeHead(204).end();
	}
	return machines.oauth(req, res);
});
let host, commands, agent, client;

server.on("upgrade", (req, socket, head) => {
	socket.on("error", () => socket.destroy());
	if (req.url.startsWith("/v1/servers/")) {
		if (req.url.includes("/connect?")) host = socket;
		machines.upgradeAgent(req, socket, head);
	} else if (req.url === "/jobs") {
		commands.upgrade(req, socket, head);
	} else machines.upgrade(req, socket, head, true);
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const port = String(server.address().port);
const bridge = { PI_ROAM_MACHINE_KIND: "pi.boat.device", PI_BRIDGE_PORT: port, PI_BRIDGE_SECRET: key };
const start = () => jobs(join(state, "commands.db"), key, machines, (m) => connect(m, Connection, bridge));
const binary = process.env.PI_BOAT_TEST_BINARY || localDaemon();
const run = (args) =>
	spawn(binary, [...args, "--state", state], { windowsHide: true, stdio: ["pipe", "ignore", "inherit"] });
const url = "http://127.0.0.1:" + port;
async function until(test) {
	const deadline = Date.now() + 12000;
	while (!(await test())) {
		if (Date.now() > deadline) throw Error("Timed out: " + test + " " + JSON.stringify(commands.list()));
		await delay(40);
	}
}
// Exit is committed before the hub releases the kept terminal. Let the fixture relay
// finish this cleanup before taking it offline or restarting the hub.
async function terminalsClosed() {
	return (await client.request("ptyList", { scope: "pi-roam.hub.commands" })).json.terminals.length === 0;
}
const opts = { cwd: state, inheritEnv: true, env: {}, timeoutMs: 15000 };
const blocked = (file) => ({
	...opts,
	argv: [
		process.execPath,
		"-e",
		`const fs=require("node:fs");fs.appendFileSync("starts","1");process.stdout.write("first");const t=setInterval(()=>{if(fs.existsSync("${file}")){clearInterval(t);process.stderr.write("last");process.exitCode=7}},30)`,
	],
});
try {
	commands = start();
	const enroll = run(["enroll", "--gateway", url, "--code-stdin"]);
	enroll.stdin.end(code + "\n");
	assert.equal((await once(enroll, "close"))[0], 0);
	const replay = await fetch(url + "/v1/oauth/token", {
		method: "POST",
		body: new URLSearchParams({
			client_id: "pi-env",
			grant_type: "urn:radius:params:oauth:grant-type:enrollment_code",
			code,
		}),
	});
	assert.equal(replay.status, 400);
	agent = run(["agent"]);
	await until(() => machines.list()[0].online);
	client = workConnection(id, Connection, bridge);
	assert.ok((await client.info()).features.includes("forwards"));
	// The coding tool calls env.exec with a shell string, a working directory and spill limits.
	const env = new RemoteExecutionEnv({ connection: client, id: "fixture", cwd: state });
	let printed = "";
	const result = getOrThrow(
		await env.exec(
			"echo pi-roam-check",
			{
				spill: { afterBytes: 65536, afterLines: 1000 },
				onOutput: (text) => {
					printed += text;
				},
			},
			BACKGROUND_CONTEXT,
		),
	);
	assert.equal(result.exitCode, 0);
	assert.equal(printed.trim(), "pi-roam-check");
	const output = [];
	const running = client.request("exec", blocked("continue"), {
		onEvent: (event, data) => output.push([event.stream, Buffer.from(data).toString()]),
	});
	running.catch(() => {});
	await until(() => output.length);
	const db = new DatabaseSync(registry);
	db.exec("UPDATE grants SET expires=0");
	db.close();
	host.destroy();
	await until(() => !machines.list()[0].online);
	writeFileSync(join(state, "continue"), "");
	const answer = await running;
	assert.equal(answer.json.exitCode, 7);
	assert.deepEqual(output, [
		["stdout", "first"],
		["stderr", "last"],
	]);
	assert.equal(readFileSync(join(state, "starts"), "utf8"), "1");
	const lost = client.request("exec", blocked("restart")).catch(() => null);
	await until(() => commands.list()[0].state === "running" && commands.output(commands.list()[0].id).tail === "first");
	const job = commands.list()[0].id;
	await commands.close();
	await lost;
	writeFileSync(join(state, "restart"), "");
	commands = start();
	await until(() => commands.output(job).state === "exited");
	assert.deepEqual(commands.output(job), { state: "exited", exitCode: 7, tail: "firstlast" });
	assert.equal(readFileSync(join(state, "starts"), "utf8"), "11");
	const controller = new AbortController();
	await assert.rejects(
		client.request("exec", blocked("never"), { signal: controller.signal, onEvent: () => controller.abort() }),
		{ code: "aborted" },
	);
	await until(() => commands.list()[0].state === "aborted");
	await assert.rejects(client.request("exec", { ...blocked("never"), timeoutMs: 300 }), { code: "timeout" });
	assert.equal(commands.list()[0].state, "timeout");
	await until(() => machines.events().filter((e) => e.operation === "rm").length >= 5);

	// A duplicate delivery uses the new transport request number, even after the job finished.
	const keyId = crypto.randomUUID();
	const scope = { session: "fixture", conversation: 1, mode: "launch" };
	const keyed = workConnection(id, Connection, bridge, { ...scope, roamJob: keyId });
	const big = {
		...opts,
		argv: [
			process.execPath,
			"-e",
			'require("node:fs").appendFileSync("large.starts","1");process.stdout.write("x".repeat(90000));process.stderr.write("exit");process.exitCode=9',
		],
	};
	try {
		for (let attempt = 0; attempt < 2; attempt++) {
			const streams = { stdout: "", stderr: "" };
			const result = await keyed.request("exec", big, {
				onEvent: (event, bytes) => {
					streams[event.stream] += Buffer.from(bytes).toString();
				},
			});
			assert.equal(result.json.exitCode, 9);
			assert.equal(streams.stdout.length, 90000);
			assert.equal(streams.stderr, "exit");
		}
		await assert.rejects(keyed.request("exec", blocked("never")), /already bound/);
		assert.equal(readFileSync(join(state, "large.starts"), "utf8"), "1");
	} finally {
		await keyed.close();
	}
	// Simulate a reboot after dispatch that loses both the terminal and the final reply.
	await until(() => machines.events().filter((e) => e.operation === "rm").length >= 6);
	await commands.close();
	const interrupted = new DatabaseSync(join(state, "commands.db"));
	const queued = crypto.randomUUID();
	interrupted
		.prepare("INSERT INTO jobs(id,machine,request,started,state) VALUES(?,?,1,?,'starting')")
		.run(queued, id, Date.now());
	interrupted.prepare("INSERT INTO launches VALUES(?,'fixture',1)").run(queued);
	interrupted.prepare("DELETE FROM replies WHERE id=? AND position>0").run(keyId);
	interrupted.prepare("UPDATE jobs SET finished=NULL,exitCode=NULL,tail=NULL,state='running' WHERE id=?").run(keyId);
	interrupted.close();
	commands = start();
	assert.equal(commands.output(queued).state, "not_started");
	const uncertain = workConnection(id, Connection, bridge, { ...scope, roamJob: keyId });
	try {
		await assert.rejects(uncertain.request("exec", big), /Inspect the machine before retrying/);
		await assert.rejects(uncertain.request("exec", big), /Inspect the machine before retrying/);
		assert.equal(readFileSync(join(state, "large.starts"), "utf8"), "1");
	} finally {
		await uncertain.close();
	}
	const cancelled = crypto.randomUUID();
	commands.cancelTask(cancelled);
	const late = workConnection(id, Connection, bridge, { ...scope, roamJob: cancelled });
	try {
		await assert.rejects(late.request("exec", big), { code: "aborted" });
	} finally {
		await late.close();
	}

	const other = hostedEnvironment(id, client, "pi.boat:fixture", state, bridge);
	await assert.rejects(other.manageJob(keyId, "another", 1, "status"), /unavailable/);
	await assert.rejects(other.manageJob(keyId, "fixture", 2, "cancel"), /unavailable/);
	assert.match(await other.manageJob(keyId, "fixture", 1, "status"), /outcome unknown[\s\S]+xxx/);
	// A crash can land after Durable's launch claim but before the request reaches the hub.
	const missing = crypto.randomUUID();
	const absent = workConnection(id, Connection, bridge, { ...scope, roamJob: missing, mode: "recover" });
	try {
		await assert.rejects(absent.request("exec", big), /Outcome unknown/);
		assert.ok(!commands.list().some((row) => row.id === missing));
		await assert.rejects(client.request("exec", { ...big, ...scope, roamJob: missing }), { code: "aborted" });
	} finally {
		await absent.close();
	}
	for (const scenario of ["write", "running", "cancel", "stop", "finished"]) {
		const context = BACKGROUND_CONTEXT;
		const faux = fauxProvider();
		const models = createModels();
		models.setProvider(faux.provider);
		const tools = createRegistry();
		tools.install(
			defineExtension({
				name: "fixture",
				tools: [createWriteTool(), ...hostedTools(createBashTool(), bridge, "fixture")],
			}),
		);
		let writes = 0;
		const env = hostedEnvironment(id, client, "pi.boat:fixture", state, bridge);
		const write = env.writeFile.bind(env);
		env.writeFile = async (path, content, ctx) => {
			const result = await write(path, content, ctx);
			writes++;
			if (writes === 1) await once(ctx.abortSignal, "abort");
			return result;
		};
		const open = async () =>
			Harness.open(
				await openNodeSqliteStorage(join(state, scenario + ".sqlite")),
				{ models, registry: tools, env: async () => env },
				context,
			);
		writeFileSync(
			join(state, "run.cjs"),
			`const fs=require("node:fs");fs.appendFileSync("${scenario}.starts","1");process.stdout.write("begin");const t=setInterval(()=>{if(fs.existsSync("${scenario}.gate")){clearInterval(t);process.stdout.write("end")}},30)`,
		);
		faux.setResponses([
			scenario === "write"
				? fauxAssistantMessage(fauxToolCall("write", { path: "write.txt", content: "saved" }), {
						stopReason: "toolUse",
					})
				: fauxAssistantMessage(fauxToolCall("bash", { command: "node run.cjs", timeout: 20 }), {
						stopReason: "toolUse",
					}),
			fauxAssistantMessage("finished"),
		]);
		let harness = await open();
		try {
			let root = await harness.root(context, { agent: { model: { provider: "faux", modelId: "faux-1" } } });
			harness.resume();
			const submissionId = (await root.submit({ type: "input", content: "test" }, context)).id;
			if (scenario === "write") {
				await until(() => writes === 1);
				await harness.close(context);
				assert.equal(readFileSync(join(state, "write.txt"), "utf8"), "saved");
				writeFileSync(join(state, "write.txt"), "changed independently");
				harness = await open();
				root = await harness.root(context);
				harness.resume();
				await (await harness.submission(submissionId, context)).wait(context);
				const page = await root.entries({}, 10, undefined, context);
				const result = page.items.find((entry) => ToolResultEntry.is(entry)).model[0];
				assert.match(result.content[0].text, /interrupted.*partially run/);
				assert.ok(page.items.some((entry) => entry.model?.[0]?.content?.[0]?.text === "finished"));
				assert.equal(writes, 1);
				assert.equal(readFileSync(join(state, "write.txt"), "utf8"), "changed independently");
				continue;
			}
			await until(
				() => commands.list()[0].state === "running" && commands.output(commands.list()[0].id).tail === "begin",
			);
			const jobId = commands.list()[0].id;
			if (scenario === "stop") {
				await root.abort(context);
				await until(() => commands.output(jobId).state === "aborted");
				await until(terminalsClosed);
				continue;
			}
			await harness.close(context);
			await commands.close();
			commands = start();
			const release = () => writeFileSync(join(state, scenario + ".gate"), "");
			if (scenario === "finished") {
				release();
				await until(() => commands.output(jobId).state === "exited");
				await until(terminalsClosed);
				// Stop the fixture relay. A finished job needs no machine to replay its result.
				const gone = once(agent, "close");
				agent.kill();
				await gone;
				await until(() => !machines.list()[0].online);
			}
			const received = [];
			if (scenario !== "finished") {
				const choose =
					(action) =>
					({ messages }) => {
						received.push(
							messages
								.at(-1)
								.content.map((part) => part.text)
								.join("\n"),
						);
						return fauxAssistantMessage(fauxToolCall("shell_job", { job: jobId, action }), { stopReason: "toolUse" });
					};
				faux.setResponses([
					choose("status"),
					choose(scenario === "cancel" ? "cancel" : "wait"),
					fauxAssistantMessage("finished"),
				]);
			}
			harness = await open();
			root = await harness.root(context);
			harness.resume();
			if (scenario === "running") {
				await until(() => received.length === 2);
				release();
			}
			await (await harness.submission(submissionId, context)).wait(context);
			const page = await root.entries({}, 10, undefined, context);
			const results = page.items.filter((entry) => ToolResultEntry.is(entry)).map((entry) => entry.model[0]);
			if (scenario === "finished") assert.equal(results[0].content[0].text, "beginend");
			else {
				assert.match(received[0], /interrupted/i);
				assert.ok(received[0].includes(jobId), received[0]);
				assert.match(received[0], /begin/);
				assert.match(received[1], /begin/);
				assert.equal(results.length, 3);
				const last = results[0].content[0].text;
				if (scenario === "cancel") {
					assert.match(last, /cancellation requested/);
					await until(() => commands.output(jobId).state === "aborted");
				} else {
					assert.match(last, /exited with code 0/);
					assert.match(last, /beginend/);
				}
			}
			assert.ok(page.items.some((entry) => entry.model?.[0]?.content?.[0]?.text === "finished"));
			if (scenario !== "finished") await until(terminalsClosed);
			assert.equal(commands.list()[0].id, jobId);
			assert.equal(readFileSync(join(state, scenario + ".starts"), "utf8"), "1");
		} finally {
			await harness.close(context);
		}
	}
	machines.revoke(id);
	assert.equal(machines.list().length, 0);
	await assert.rejects(client.request("lstat", { path: state }));
} finally {
	await client?.close();
	await commands?.close();
	if (agent && agent.exitCode === null && agent.signalCode === null) {
		const gone = once(agent, "close");
		agent.kill();
		await gone;
	}
	machines.close();
	life.close();
	server.closeAllConnections();
	server.close();
	rmSync(state, { recursive: true, force: true, maxRetries: 5 });
}
