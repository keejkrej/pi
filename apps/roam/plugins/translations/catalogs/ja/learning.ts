// ja catalog for pi.learning.

import type { MessagesOf, Translation } from "@earendil-works/pi-roam/v1";
import type { messages } from "@earendil-works/pi-roam/v1/learning";

export const catalog = {
	namespace: "pi.learning",
	locale: "ja",
	messages: {
		title: "学習ツール",
		note: "信頼済みの非公開セッションだけが使用できます。変更を保存できるのは学習セッションだけです。",
		hidden: "ここでは学習ツールが無効です。",
		history: "会話履歴を分析",
		recall: "メモリとスキルを読む",
		pending: "次のメッセージ群を読む",
		record: "学習内容と進捗を保存",
	} satisfies MessagesOf<typeof messages>,
} satisfies Translation;
