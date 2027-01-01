// The durable boundary between a replayed tool and the one command it owns.
import { createHash, randomUUID } from "node:crypto";

export function journal(db) {
	db.exec(`CREATE TABLE IF NOT EXISTS launches(id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, pending BLOB);
		CREATE TABLE IF NOT EXISTS owners(id TEXT PRIMARY KEY, session TEXT NOT NULL, conversation INTEGER NOT NULL);
		CREATE TABLE IF NOT EXISTS cancelled(id TEXT PRIMARY KEY);
		CREATE TABLE IF NOT EXISTS replies(id TEXT, position INTEGER, frame BLOB NOT NULL, PRIMARY KEY(id,position)) WITHOUT ROWID;`);
	const find = db.prepare("SELECT machine,fingerprint FROM jobs LEFT JOIN launches USING(id) WHERE id=?");
	const next = db.prepare("SELECT frame FROM replies WHERE id=? AND position=?");
	const append = db.prepare("INSERT INTO replies VALUES(?,?,?)");
	const listeners = new Map();
	function atomic(change) {
		db.exec("BEGIN IMMEDIATE");
		try {
			change();
			db.exec("COMMIT");
		} catch (error) {
			db.exec("ROLLBACK");
			throw error;
		}
	}
	function admit(machine, request, data, { roamJob: key, session, conversation }) {
		const id = key === undefined ? randomUUID() : key;
		if (typeof id !== "string" || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id))
			throw Error("Invalid job id");
		// Exclude only the transport's changing frame length, type and request number.
		const fingerprint = createHash("sha256").update(data.subarray(9)).digest("hex");
		const existing = find.get(id);
		if (existing) {
			if (existing.machine !== machine || existing.fingerprint !== fingerprint)
				throw Error("Job already bound to another command or machine");
			return { id };
		}
		if (db.prepare("SELECT 1 FROM cancelled WHERE id=?").get(id))
			throw Object.assign(Error("Cancelled before launch"), { code: "aborted" });
		const started = Date.now();
		atomic(() => {
			db.prepare("INSERT INTO jobs(id,machine,request,started,state) VALUES(?,?,?,?,'starting')").run(
				id,
				machine,
				request,
				started,
			);
			// A restart before dispatch ends the call. Keep only the dispatch marker, never the command.
			db.prepare("INSERT INTO launches VALUES(?,?,1)").run(id, fingerprint);
			if (key !== undefined) db.prepare("INSERT INTO owners VALUES(?,?,?)").run(id, session, conversation);
		});
		return { id, created: { id, machine, request, started } };
	}
	// The same cursor handles history and live frames. A slow reader only queues one frame in memory.
	function follow(id, socket, request, onEnd) {
		const readers = listeners.get(id) ?? new Set();
		listeners.set(id, readers);
		let position = 0,
			busy = false;
		const detach = () => {
			if (!readers.delete(pump)) return;
			if (!readers.size) listeners.delete(id);
			onEnd();
		};
		function pump() {
			if (busy || !readers.has(pump) || socket.readyState !== 1) return;
			const row = next.get(id, position);
			if (!row) return;
			const bytes = Buffer.from(row.frame);
			position += bytes.length;
			bytes.writeUInt32BE(request, 5);
			busy = true;
			socket.send(bytes, (error) => {
				busy = false;
				if (error || bytes[4] !== 4) detach();
				else pump();
			});
		}
		readers.add(pump);
		pump();
		return detach;
	}
	function publish(job, bytes) {
		append.run(job.id, job.position, bytes);
		job.position += bytes.length;
	}
	function notify(id) {
		for (const pump of listeners.get(id) ?? []) pump();
	}
	return {
		admit,
		lookup(machine, { roamJob, session, conversation }) {
			return db
				.prepare(
					"SELECT jobs.id,finished,state,stop,exitCode,tail FROM jobs JOIN owners USING(id) WHERE jobs.id=? AND machine=? AND session=? AND conversation=?",
				)
				.get(roamJob, machine, session, conversation);
		},
		follow,
		// Stop travels over HTTP and can arrive before an already queued WebSocket request.
		cancelBeforeLaunch(id) {
			if (id && !find.get(id)) db.prepare("INSERT OR IGNORE INTO cancelled VALUES(?)").run(id);
		},
		// Clear pending before transmission. An ambiguous launch can only be looked up by its tag.
		dispatch(id) {
			if (!db.prepare("UPDATE launches SET pending=NULL WHERE id=? AND pending IS NOT NULL").run(id).changes)
				throw Error("Already dispatched");
		},
		output(job, bytes) {
			publish(job, bytes);
			notify(job.id);
		},
		finish(job, state, reply, exitCode) {
			const at = Date.now();
			atomic(() => {
				db.prepare("UPDATE jobs SET finished=?,state=?,exitCode=?,tail=? WHERE id=?").run(
					at,
					state,
					exitCode ?? null,
					job.tail ?? null,
					job.id,
				);
				db.prepare("UPDATE launches SET pending=NULL WHERE id=?").run(job.id);
				publish(job, reply);
			});
			job.finished = at;
			notify(job.id);
		},
		recover() {
			const jobs = db
				.prepare(`SELECT jobs.*,pending,coalesce((SELECT position+length(frame) FROM replies WHERE replies.id=jobs.id ORDER BY position DESC LIMIT 1),0) AS position
				FROM jobs LEFT JOIN launches USING(id) WHERE finished IS NULL`)
				.all();
			const prior = db.prepare("SELECT frame FROM replies WHERE id=? ORDER BY position DESC");
			for (const job of jobs) {
				const chunks = [];
				let length = 0;
				for (const { frame } of prior.iterate(job.id)) {
					const bytes = Buffer.from(frame);
					const payload = bytes.subarray(13 + bytes.readUInt32BE(9));
					chunks.push(payload);
					length += payload.length;
					if (length >= 65536) break;
				}
				job.tail = Buffer.concat(chunks.reverse()).subarray(-65536);
			}
			return jobs;
		},
		close() {
			for (const readers of listeners.values()) readers.clear();
			listeners.clear();
		},
	};
}
