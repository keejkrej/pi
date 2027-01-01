// Bounded reads of the hub and a single atomic write for the designated learner.

import {
	arr,
	bool,
	EpochMs,
	int,
	method,
	nul,
	obj,
	oneOf,
	opt,
	Server,
	SessionId,
	type Static,
	str,
	union,
} from "@earendil-works/pi-roam/v1";
import { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { learningPlugin } from "./plugin.ts";

const Positive = int({ min: 1, max: Number.MAX_SAFE_INTEGER });
const Cursor = obj({ position: Positive, offset: int({ min: 0 }) });
const Role = oneOf("user", "assistant");

export const HistoryQuery = obj({
	query: opt(str({ min: 1, max: 500 })),
	session: opt(SessionId),
	conversation: opt(ConversationKey),
	role: opt(Role),
	since: opt(EpochMs),
	before: opt(EpochMs),
	cursor: opt(Cursor),
});
export type HistoryQuery = Static<typeof HistoryQuery>;

const Message = obj({
	session: SessionId,
	conversation: ConversationKey,
	entry: Positive,
	role: Role,
	messageAt: EpochMs,
	text: str(),
	position: Positive,
});
export const HistoryPage = obj({ messages: arr(Message), next: union([Cursor, nul()]) });
export type HistoryPage = Static<typeof HistoryPage>;

const Topic = str({ min: 1, max: 100 });
const Category = oneOf("memory", "skill");
const Revision = obj({
	revision: Positive,
	category: Category,
	topic: Topic,
	text: str(),
	at: EpochMs,
	session: SessionId,
	conversation: ConversationKey,
	entry: Positive,
});

export const RecallQuery = obj({
	category: opt(Category),
	topic: opt(Topic),
	before: opt(Positive),
	versions: opt(bool()),
});
export type RecallQuery = Static<typeof RecallQuery>;
export const Recalled = obj({ items: arr(Revision), more: bool() });
export type Recalled = Static<typeof Recalled>;

const Token = str({ min: 64, max: 64 });
export const Pending = union([obj({ token: Token, messages: arr(Message) }), nul()]);
export type Pending = Static<typeof Pending>;

const Change = obj({
	category: Category,
	topic: Topic,
	text: str({ max: 6000 }),
	entry: Positive,
	previous: int({ min: 0 }),
});
export const RecordBatch = obj({ token: Token, changes: arr(Change, { max: 8 }) });
export type RecordBatch = Static<typeof RecordBatch>;
export const Recorded = obj({ revisions: arr(Positive) });

/** Only server-approved workers can reach this object. A worker cannot supply its own identity. */
export const Learning = learningPlugin.remote("learning", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({ session: SessionId }),
	methods: {
		history: method(HistoryQuery, HistoryPage),
		recall: method(RecallQuery, Recalled),
		pending: method(obj({}), Pending),
		record: method(RecordBatch, Recorded),
	},
});
