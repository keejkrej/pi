// A copy sets the new session id without changing the environment of the test process.
// Use a real server and worker to prove that the clock, admission, code mode and durable write work together.

import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { cp, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as context, sessionOf, Workspace } from "@earendil-works/pi-roam/v1";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionControl, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	callAnswer,
	ids,
	owner,
	TEST_MODEL_PROVIDER,
	testModelProvider,
	testServer,
} from "@earendil-works/pi-roam/v1/testing";
import { harnessBuiltIns } from "../../../test/support.ts";
import { eventually } from "../../../test/until.ts";
import { Learning } from "../own.ts";
import { LearningStore } from "../store.ts";

it("wakes a private Pi, analyzes an earlier session without a browser and saves a cited memory", async () => {
	const leaveOut = harnessBuiltIns("search", "runner", "mentions");
	let t = await testServer({ plugins: [TEST_MODEL_PROVIDER], leaveOut, idleMs: 30000 }, context);
	try {
		const by = await owner(t, context);
		const things = await t.host.get(Things, {}, context);
		const pi = await things.pi({}, context);
		const code = `
			const batch=await tools.pi__learning__tools__pending({});
			const history=await tools.pi__learning__tools__history({query:"concise"});
			const recalled=await tools.pi__learning__tools__recall({});
			if(history.messages[0].text!=="Keep reviews concise" || recalled.items.length)throw Error("unexpected history");
			return await tools.pi__learning__tools__record({token:batch.token,changes:[
				{category:"memory",topic:"reviews",text:"Short reviews",entry:batch.messages[0].entry,previous:0}
			]});`;
		const provider = await testModelProvider(
			t,
			{ workspace: pi, by, script: [callAnswer("codemode", { code }), "Recorded"] },
			context,
		);
		const client = await t.client(by, context);
		async function privateSession(name: string) {
			const { workspace } = await makeWorkspace(
				things,
				SessionWorkspace,
				{
					workspace: pi,
					name,
					input: { model: { provider, model: ids.model("faux-1"), thinking: "off" } },
					by: { kind: "person", person: by.person },
				},
				context,
			);
			const place = await client.get(Workspace, { workspace }, context);
			await place.setPrivate!({ private: true }, context);
			place.release();
			return sessionOf(workspace);
		}
		const learnerFile = join(t.dataDir, "learner.id");
		const reader = await privateSession("Reader");
		const folder = join(t.dataDir, "server");
		const source = await privateSession("Earlier");
		{
			using db = new DatabaseSync(join(folder, "search.sqlite"));
			db.prepare(
				"INSERT INTO messages(session,conversation,entry,role,messageAt,text) VALUES(?, '1',1,'user',1,'Keep reviews concise')",
			).run(source);
			db.prepare("INSERT INTO cursors VALUES(?,'1',1)").run(source);
		}
		const plugin = join(t.shippedRoot, "learning");
		await cp(new URL("../", import.meta.url), plugin, { recursive: true });
		const manifest = join(plugin, "plugin.json");
		await writeFile(manifest, (await readFile(manifest, "utf8")).replace('"default": "off"', '"default": "on"'));
		const settings = join(plugin, "settings.ts");
		await writeFile(
			settings,
			(await readFile(settings, "utf8"))
				.replace("process.env.PI_ROAM_LEARNING_FILE", JSON.stringify(learnerFile))
				.replace('env.PI_ROAM_LEARNING_READERS ?? ""', JSON.stringify(reader)),
		);
		t = await t.restart(context);
		await assert.rejects(
			t.host.root(async (ctx) => ctx.get(Learning, {}), context, { principal: { kind: "worker", session: source } }),
		);
		await eventually(
			async () => existsSync(learnerFile),
			(made) => made || t.errors.length > 0,
		);
		assert.deepEqual(t.errors, []);
		const session = ids.session(await readFile(learnerFile, "utf8"));
		await eventually(
			() => t.workers(context),
			(workers) => t.errors.length > 0 || workers[session]?.status === "running",
		);
		assert.deepEqual(t.errors, []);
		const control = await t.host.get(SessionControl, { session }, context);
		await eventually(
			() => control.answer({}, context),
			(answer) => t.errors.length > 0 || answer.answers.length > 0,
		);
		assert.deepEqual(t.errors, []);
		await t.host.root(
			async (ctx) => {
				const read = await ctx.get(Learning, {});
				assert.equal((await read.history({ session: source }, ctx)).messages[0]?.text, "Keep reviews concise");
				await assert.rejects(read.pending({}, ctx), /only the learner/);
				const person = await t.client(by, context);
				const workspace = await person.get(Workspace, { workspace: reader }, context);
				await workspace.setPrivate!({ private: false }, context);
				workspace.release();
				await assert.rejects(read.history({}, ctx), /private session/);
			},
			context,
			{ principal: { kind: "worker", session: reader } },
		);
		const store = new LearningStore(folder, session);
		try {
			assert.deepEqual(
				store.recall({}).items.map((item) => [item.session, item.topic, item.text]),
				[[source, "reviews", "Short reviews"]],
			);
			assert.equal(store.pending(), null);
		} finally {
			store.close();
		}
	} finally {
		await t.close(context);
	}
});
