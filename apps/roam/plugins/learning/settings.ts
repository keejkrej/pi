// Only explicitly trusted session workers receive access, even if the tools kind is inherited.

import { existsSync, readFileSync } from "node:fs";
import type { SessionId } from "@earendil-works/pi-roam/v1";

export type Settings = {
	learner: SessionId;
	readers: ReadonlySet<string>;
	intervalMs: number;
};

/** A personal hub can provision a learner once and share its id with new session workers. */
export const learnerFile = process.env.PI_ROAM_LEARNING_FILE;

/** Read the personal server's operator configuration at facet startup. */
export function settings(env: NodeJS.ProcessEnv): Settings | undefined {
	const file = learnerFile;
	const learner =
		env.PI_ROAM_LEARNING_SESSION?.trim() ||
		(file && existsSync(file) ? readFileSync(file, "utf8").trim() : undefined);
	if (!learner) return undefined;
	const seconds = Number(env.PI_ROAM_LEARNING_INTERVAL_SECONDS ?? 3600);
	if (!Number.isSafeInteger(seconds) || seconds < 60 || seconds > 86400) {
		throw new Error("learning: interval must be 60 to 86400 seconds");
	}
	const readers = new Set(
		(env.PI_ROAM_LEARNING_READERS ?? "")
			.split(",")
			.map((value) => value.trim())
			.filter(Boolean),
	);
	// Session ids are opaque strings. The server verifies the workspace and its privacy before use.
	return { learner: learner as SessionId, readers, intervalMs: seconds * 1000 };
}
