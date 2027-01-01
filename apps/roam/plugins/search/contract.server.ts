// Read-only access to committed messages for trusted, server-side history processing.

import type { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { GAP_TOKEN, TOKEN_BREAK } from "./message-query.ts";

/** Attach the current index read-only. Call after startup. Refuse an absent or incompatible index. */
export function attachTranscriptIndex(db: DatabaseSync, path: string): void {
	db.prepare("ATTACH DATABASE ? AS archive").run(`${pathToFileURL(path).href}?mode=ro`);
	if (db.prepare("PRAGMA archive.user_version").get()?.user_version !== 2) {
		db.exec("DETACH DATABASE archive");
		throw new Error("search: incompatible transcript index");
	}
	// Undo indexing separators without SQLite string functions, which stop at an embedded NUL.
	db.function("transcript_text", { deterministic: true }, (value) =>
		// The strict messages table stores non-null TEXT.
		(value as string)
			.replaceAll(GAP_TOKEN, "")
			.replaceAll(TOKEN_BREAK, ""),
	);
	db.exec(`CREATE TEMP VIEW transcript AS
		SELECT rowid AS position, session, conversation, entry, role, messageAt, transcript_text(text) AS text
		FROM archive.messages`);
}

export { historyMatch } from "./history-query.ts";
