// The durable learning ledger lives apart from the rebuildable search index.
// One writer (the server) owns progress, outstanding work and all knowledge revisions.

import { createHash, randomUUID } from "node:crypto";
import { chmodSync, closeSync, openSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { epochNow, invalid, type SessionId } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { attachTranscriptIndex, historyMatch } from "@earendil-works/pi-roam/v1/server/search";
import type { HistoryPage, HistoryQuery, Pending, Recalled, RecallQuery, RecordBatch } from "./own.ts";

type Message = HistoryPage["messages"][number];
type Source = { session: SessionId; conversation: ConversationKey; entry: number; offset: number };
type Job = Source & { last: number; token: string; sent: number; attempt: string; attempts: number };

const PAGE_SIZE = 24;
const TEXT_LIMIT = 18000;
const MAX_ATTEMPTS = 3;

/** A single connection with a read-only transcript view. Open it only after the search service starts. */
export class LearningStore {
	readonly #db: DatabaseSync;
	readonly #learner: SessionId;

	constructor(folder: string, learner: SessionId) {
		this.#learner = learner;
		const path = join(folder, "learning.sqlite");
		closeSync(openSync(path, "a", 0o600));
		chmodSync(path, 0o600);
		const db = new DatabaseSync(path);
		this.#db = db;
		try {
			attachTranscriptIndex(db, join(folder, "search.sqlite"));
			db.exec("PRAGMA main.journal_mode=WAL; PRAGMA main.synchronous=FULL;");
			const version = db.prepare("PRAGMA main.user_version").get()?.user_version;
			if (version === 0) db.exec(SCHEMA);
			else if (version !== 1) throw new Error("learning: unknown ledger version");
			this.reconcile();
		} catch (error) {
			db.close();
			throw error;
		}
	}

	close(): void {
		this.#db.close();
	}

	/** Reconcile a removed session or a recovered transcript tail, including downtime with the plugin off. */
	reconcile(): void {
		// During an index rebuild unopened conversations have no cursor. Only a tombstone proves removal.
		this.#db.exec(`DELETE FROM progress WHERE session IN (SELECT session FROM archive.deleted_sessions)
			OR EXISTS (SELECT 1 FROM archive.cursors c WHERE c.session=progress.session
				AND c.conversation=progress.conversation AND c.through<progress.entry);
			DELETE FROM revisions WHERE session IN (SELECT session FROM archive.deleted_sessions);
			DELETE FROM job WHERE session IN (SELECT session FROM archive.deleted_sessions);`);
	}

	remove(session: SessionId): void {
		this.#write(() => {
			for (const table of ["progress", "job", "revisions"])
				this.#db.prepare(`DELETE FROM ${table} WHERE session=?`).run(session);
		});
	}

	/** Ascending insertion order, including late arrivals. The cursor can resume inside a long message. */
	history(args: HistoryQuery): HistoryPage {
		const conditions = ["position>=?"];
		const values: SQLInputValue[] = [args.cursor?.position ?? 1];
		for (const key of ["session", "conversation", "role"] as const) {
			const value = args[key];
			if (value !== undefined) {
				conditions.push(`${key}=?`);
				values.push(value);
			}
		}
		if (args.since !== undefined) {
			conditions.push("messageAt>=?");
			values.push(args.since);
		}
		if (args.before !== undefined) {
			conditions.push("messageAt<?");
			values.push(args.before);
		}
		if (args.query !== undefined) {
			const match = historyMatch(args.query);
			if (match === undefined) return { messages: [], next: null };
			conditions.push("position IN (SELECT rowid FROM archive.message_search WHERE message_search MATCH ?)");
			values.push(match);
		}
		const rows = this.#db
			.prepare(`SELECT * FROM transcript WHERE ${conditions.join(" AND ")} ORDER BY position LIMIT ?`)
			.iterate(...values, PAGE_SIZE + 1);
		return page(rows, args.cursor);
	}

	/** Current knowledge by default. Include retired topics and earlier text with versions. */
	recall(args: RecallQuery): Recalled {
		const rows = this.#db
			.prepare(`SELECT revision,category,topic,text,at,session,conversation,entry FROM revisions r
			WHERE (? OR (text<>'' AND revision=(SELECT max(revision) FROM revisions WHERE topic=r.topic AND category=r.category)))
			AND (? IS NULL OR category=?) AND (? IS NULL OR topic=?) AND revision<?
			ORDER BY revision DESC LIMIT 6`)
			.all(
				args.versions ? 1 : 0,
				args.category ?? null,
				args.category ?? null,
				args.topic ?? null,
				args.topic ?? null,
				args.before ?? Number.MAX_SAFE_INTEGER,
			);
		// Strict schema, written only by record from checked arguments and indexed sources.
		return { items: rows.slice(0, 5) as unknown as Recalled["items"], more: rows.length > 5 };
	}

	/** Pin a batch until its agent acknowledges it. Revalidate it after a trim, deletion or index rebuild. */
	pending(): Pending {
		const active = this.#job();
		if (active) {
			const batch = this.#batch(active, active.last);
			if (active.session !== this.#learner && batch.token === active.token)
				return { token: active.token, messages: batch.messages };
			this.#db.exec("DELETE FROM job");
		}
		// Each conversation has its own cursor. Forks and late-indexed sessions cannot be skipped by a global clock.
		const row = this.#db
			.prepare(`SELECT c.session,c.conversation,coalesce(p.entry,0) AS entry,coalesce(p.offset,0) AS offset
			FROM archive.cursors c LEFT JOIN progress p USING(session,conversation)
			WHERE c.session<>? AND (c.through>coalesce(p.entry,0) OR p.offset>0)
			AND EXISTS (SELECT 1 FROM archive.messages m WHERE m.session=c.session AND m.conversation=c.conversation
				AND m.entry>=coalesce(p.entry,0)+CASE WHEN p.offset>0 THEN 0 ELSE 1 END)
			ORDER BY coalesce(p.at,0),c.session,c.conversation LIMIT 1`)
			.get(this.#learner);
		if (!row) return null;
		// The ids come from search cursors and progress carries non-negative integers.
		const source = row as unknown as Source;
		const { messages, token } = this.#batch(source, Number.MAX_SAFE_INTEGER);
		const last = messages.at(-1);
		if (!last) return null;
		this.#db
			.prepare("INSERT INTO job VALUES (1,?,?,?,?,?,?,0,?,0)")
			.run(source.session, source.conversation, source.entry, source.offset, last.entry, token, randomUUID());
		return { messages, token };
	}

	/** Reuse the same request id if submission failed or the server stopped before acknowledgement. */
	dispatch(now: number, interval: number): string | undefined {
		if (!this.pending()) return undefined;
		const job = this.#job()!;
		// A missing tool or a model that never records must not burn through the user's subscription.
		if (job.attempts >= MAX_ATTEMPTS) return undefined;
		if (job.sent === 0) return job.attempt;
		if (now - job.sent < interval) return undefined;
		const attempt = randomUUID();
		this.#db.prepare("UPDATE job SET attempt=?,sent=0").run(attempt);
		return attempt;
	}

	sent(attempt: string, now: number): void {
		this.#db.prepare("UPDATE job SET sent=?,attempts=attempts+1 WHERE attempt=? AND sent=0").run(now, attempt);
	}

	/** Check the evidence and every previous revision before advancing the cursor, including for no changes. */
	record({ token, changes }: RecordBatch): { revisions: number[] } {
		return this.#write(() => {
			const job = this.#job();
			if (!job || job.token !== token) throw invalid("args", "learning: stale batch");
			const batch = this.#batch(job, job.last);
			const last = batch.messages.at(-1);
			if (!last || batch.token !== token) throw invalid("args", "learning: source changed");
			const at = epochNow();
			const revisions: number[] = [];
			for (const change of changes) {
				const { category, topic, text, entry, previous } = change;
				if (!batch.messages.some((message) => message.entry === entry))
					throw invalid("args", "learning: cite an entry in this batch");
				if (!topic.trim() || topic !== topic.trim() || (text !== "" && !text.trim()))
					throw invalid("args", "learning: blank topic or text");
				const current =
					this.#db
						.prepare("SELECT revision FROM revisions WHERE category=? AND topic=? ORDER BY revision DESC LIMIT 1")
						.get(category, topic)?.revision ?? 0;
				if (current !== previous || (previous === 0 && text === ""))
					throw invalid("args", "learning: check the latest revision");
				const revision = this.#db
					.prepare(`INSERT INTO revisions(category,topic,text,at,session,conversation,entry)
					VALUES(?,?,?,?,?,?,?)`)
					.run(category, topic, text, at, job.session, job.conversation, entry).lastInsertRowid;
				revisions.push(Number(revision));
			}
			const offset = batch.next?.position === last.position ? batch.next.offset : 0;
			this.#db
				.prepare("INSERT OR REPLACE INTO progress VALUES(?,?,?,?,?)")
				.run(job.session, job.conversation, last.entry, offset, at);
			this.#db.exec("DELETE FROM job");
			return { revisions };
		});
	}

	#batch(source: Source, last: number) {
		const rows = this.#db
			.prepare(`SELECT * FROM transcript WHERE session=? AND conversation=? AND entry>=? AND entry<=?
			ORDER BY entry LIMIT ?`)
			.iterate(
				source.session,
				source.conversation,
				source.entry + (source.offset === 0 ? 1 : 0),
				last,
				PAGE_SIZE + 1,
			);
		const batch = page(rows, undefined, source.offset);
		const hash = createHash("sha256");
		for (const message of batch.messages) {
			for (const field of [
				message.session,
				message.conversation,
				message.entry,
				message.role,
				message.messageAt,
				message.text,
				source.offset,
			]) {
				const value = String(field);
				hash.update(String(value.length)).update(":").update(value);
			}
		}
		return { ...batch, token: hash.digest("hex") };
	}

	#job(): Job | undefined {
		// A singleton in the versioned schema. Only pending and dispatch write these fields.
		return this.#db.prepare("SELECT * FROM job").get() as unknown as Job | undefined;
	}

	#write<T>(run: () => T): T {
		this.#db.exec("BEGIN");
		try {
			const result = run();
			this.#db.exec("COMMIT");
			return result;
		} catch (error) {
			if (this.#db.isTransaction) this.#db.exec("ROLLBACK");
			throw error;
		}
	}
}

function page(rows: Iterable<unknown>, cursor?: HistoryQuery["cursor"], initialOffset = 0): HistoryPage {
	const messages: Message[] = [];
	let left = TEXT_LIMIT;
	for (const row of rows) {
		// The transcript view contains the checked feed fields plus the index's rowid.
		const message = row as Message;
		const offset = cursor?.position === message.position ? cursor.offset : messages.length === 0 ? initialOffset : 0;
		if (messages.length === PAGE_SIZE || left === 0)
			return { messages, next: { position: message.position, offset } };
		if (offset >= message.text.length) continue;
		let end = offset + left;
		if (end < message.text.length && /[\uD800-\uDBFF]/.test(message.text.charAt(end - 1))) end--;
		const text = message.text.slice(offset, end);
		if (text) messages.push({ ...message, text });
		if (end < message.text.length) return { messages, next: { position: message.position, offset: end } };
		left -= text.length;
	}
	return { messages, next: null };
}

const SCHEMA = `
	BEGIN;
	CREATE TABLE progress(session TEXT, conversation TEXT, entry INTEGER NOT NULL, offset INTEGER NOT NULL, at INTEGER NOT NULL,
		PRIMARY KEY(session,conversation)) STRICT;
	CREATE TABLE job(singleton INTEGER PRIMARY KEY CHECK(singleton=1),session TEXT NOT NULL,conversation TEXT NOT NULL,
		entry INTEGER NOT NULL,offset INTEGER NOT NULL,last INTEGER NOT NULL,token TEXT NOT NULL,sent INTEGER NOT NULL,
		attempt TEXT NOT NULL,attempts INTEGER NOT NULL) STRICT;
	CREATE TABLE revisions(revision INTEGER PRIMARY KEY AUTOINCREMENT, category TEXT NOT NULL, topic TEXT NOT NULL,
		text TEXT NOT NULL,at INTEGER NOT NULL,session TEXT NOT NULL,conversation TEXT NOT NULL,entry INTEGER NOT NULL) STRICT;
	CREATE INDEX by_topic ON revisions(category,topic,revision);
	CREATE INDEX by_session ON revisions(session);
	PRAGMA main.user_version=1;
	COMMIT;
`;
