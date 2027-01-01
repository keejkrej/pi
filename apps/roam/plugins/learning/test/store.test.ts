// Exercise the real search database created by a test server. Populate committed ranges directly to test
// recovery and interleaving without model calls or starting one worker per source.

import assert from "node:assert/strict";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, before, describe, it } from "node:test";
import { BACKGROUND_CONTEXT as context, epochOf, type SessionId } from "@earendil-works/pi-roam/v1";
import { attachTranscriptIndex } from "@earendil-works/pi-roam/v1/server/search";
import { ids, type TestServer, testServer } from "@earendil-works/pi-roam/v1/testing";
import { harnessBuiltIns } from "../../../test/support.ts";
import { LearningStore } from "../store.ts";

const learner = ids.session("learner");
const source = ids.session("source");
const conversation = ids.conversation("1");
const lesson = { category: "memory", topic: "review", text: "Prefer short reviews", entry: 1, previous: 0 } as const;

describe("hub learning", () => {
	let server: TestServer;
	let db: DatabaseSync;
	let store: LearningStore;
	let folder: string;
	before(async () => {
		server = await testServer({ leaveOut: harnessBuiltIns("search") }, context);
		folder = join(server.dataDir, "server");
		db = new DatabaseSync(join(folder, "search.sqlite"));
		store = new LearningStore(folder, learner);
	});
	after(async () => {
		store?.close();
		db?.close();
		await server?.close(context);
	});

	function append(session: SessionId, entry: number, text: string) {
		db.prepare("INSERT INTO messages(session,conversation,entry,role,messageAt,text) VALUES(?,?,?,'user',?,?)").run(
			session,
			conversation,
			entry,
			entry,
			text,
		);
		db.prepare("INSERT OR REPLACE INTO cursors VALUES(?,?,?)").run(session, conversation, entry);
	}

	it("keeps the transcript attachment read-only", () => {
		using view = new DatabaseSync(":memory:");
		attachTranscriptIndex(view, join(folder, "search.sqlite"));
		assert.throws(() => view.exec("DELETE FROM archive.messages WHERE 0"), /readonly/);
	});

	it("keeps progress while a previously reviewed conversation is absent from the index", () => {
		const session = ids.session("rebuilt");
		append(session, 1, "Already reviewed");
		store.record({ token: store.pending()!.token, changes: [] });
		db.prepare("DELETE FROM messages WHERE session=?").run(session);
		db.prepare("DELETE FROM cursors WHERE session=?").run(session);
		store.reconcile();
		append(session, 1, "Already reviewed");
		append(session, 2, "New material");
		const next = store.pending()!;
		assert.deepEqual(
			next.messages.map((message) => message.text),
			["New material"],
		);
		store.record({ token: next.token, changes: [] });
	});

	it("pins the input across restarts, accepts a revision once and ignores its own chat", () => {
		append(learner, 1, "Review a batch");
		assert.equal(store.pending(), null);
		append(source, 1, "Keep reviews concise");
		const initial = store.pending()!;
		const attempt = store.dispatch(1, 60);
		assert.ok(attempt);
		store.close();
		store = new LearningStore(folder, learner);
		assert.equal(store.dispatch(2, 60), attempt);
		store.sent(attempt, 3);
		assert.equal(store.dispatch(62, 60), undefined);
		assert.notEqual(store.dispatch(63, 60), attempt);
		append(source, 2, "A second preference");
		assert.deepEqual(store.pending(), initial);
		assert.deepEqual(
			store.history({ query: "reviews", since: epochOf(1), before: epochOf(2) }).messages.map((m) => m.text),
			["Keep reviews concise"],
		);
		assert.deepEqual(store.pending(), initial);
		const record = { token: initial.token, changes: [lesson] };
		const [revision] = store.record(record).revisions;
		assert.ok(revision);
		assert.throws(() => store.record(record), /stale batch/);
		assert.deepEqual(
			store.pending()?.messages.map((m) => m.entry),
			[2],
		);
		const item = store.recall({}).items[0]!;
		assert.deepEqual(
			[item.topic, item.revision, item.session, item.conversation, item.entry],
			[lesson.topic, revision, source, conversation, 1],
		);
		store.record({ token: store.pending()!.token, changes: [] });
		assert.equal(store.pending(), null);
	});

	it("stops automatic retries across restarts and resumes after manual review", () => {
		const session = ids.session("paused");
		append(session, 1, "First");
		const token = store.pending()!.token;
		for (const now of [1, 61, 121]) {
			const attempt = store.dispatch(now, 60);
			assert.ok(attempt);
			store.sent(attempt, now);
		}
		store.close();
		store = new LearningStore(folder, learner);
		append(session, 2, "Second");
		assert.equal(store.dispatch(181, 60), undefined);
		assert.equal(store.pending()?.token, token);
		store.record({ token, changes: [] });
		assert.ok(store.dispatch(182, 60));
		store.record({ token: store.pending()!.token, changes: [] });
	});

	it("rolls back a whole batch on an invalid citation or version and keeps past skills", () => {
		const session = ids.session("workflow");
		append(session, 1, "Use a narrow test first.");
		const token = store.pending()!.token;
		const change = { ...lesson, category: "skill", topic: "tests", text: "Run one test first" } as const;
		assert.throws(() => store.record({ token, changes: [change, { ...change, entry: 8 }] }), /cite an entry/);
		assert.deepEqual(store.recall({ topic: "tests" }).items, []);
		const [previous] = store.record({ token, changes: [change] }).revisions;
		assert.ok(previous);
		append(session, 2, "Test related cases too.");
		const update = store.pending()!.token;
		assert.throws(() => store.record({ token: update, changes: [{ ...change, entry: 2 }] }), /latest revision/);
		store.record({ token: update, changes: [{ ...change, previous, entry: 2, text: "Include related cases" }] });
		assert.deepEqual(
			store.recall({ topic: "tests", versions: true }).items.map((i) => i.text),
			["Include related cases", change.text],
		);
		assert.deepEqual(
			store.recall({ topic: "tests" }).items.map((i) => i.text),
			["Include related cases"],
		);
		store.remove(session);
		db.prepare("DELETE FROM messages WHERE session=?").run(session);
		db.prepare("DELETE FROM cursors WHERE session=?").run(session);
		assert.deepEqual(store.recall({ topic: "tests", versions: true }).items, []);
	});

	it("resumes inside a long message without splitting a Unicode character", () => {
		const session = ids.session("long");
		const text = `${"a".repeat(17999)}𐀀tail`;
		append(session, 1, text);
		const first = store.history({ session });
		assert.equal(first.messages[0]?.text.length, 17999);
		const second = store.history({ session, cursor: first.next! });
		assert.equal(second.messages[0]?.text, "𐀀tail");
		assert.equal(second.next, null);
		const batch = store.pending()!;
		assert.deepEqual(batch.messages, first.messages);
		store.record({ token: batch.token, changes: [] });
		assert.deepEqual(store.pending()?.messages, second.messages);
		store.record({ token: store.pending()!.token, changes: [] });
		assert.equal(store.pending(), null);
	});

	it("rejects replaced evidence and discards a deleted source before retry", () => {
		const session = ids.session("deleted");
		append(session, 1, "Old evidence");
		const token = store.pending()!.token;
		db.prepare("DELETE FROM messages WHERE session=?").run(session);
		assert.throws(() => store.record({ token, changes: [lesson] }), /source changed/);
		db.prepare("DELETE FROM cursors WHERE session=?").run(session);
		db.prepare("INSERT INTO deleted_sessions VALUES(?)").run(session);
		store.reconcile();
		assert.equal(store.pending(), null);
	});
});
