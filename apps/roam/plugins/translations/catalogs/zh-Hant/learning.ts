// zh-Hant catalog for pi.learning.

import type { MessagesOf, Translation } from "@earendil-works/pi-roam/v1";
import type { messages } from "@earendil-works/pi-roam/v1/learning";

export const catalog = {
	namespace: "pi.learning",
	locale: "zh-Hant",
	messages: {
		title: "學習工具",
		note: "只有受信任的私人工作階段可以使用這些工具。只有學習工作階段可以儲存變更。",
		hidden: "已在這裡停用學習工具。",
		history: "分析對話記錄",
		recall: "讀取記憶和技能",
		pending: "讀取下一批訊息",
		record: "儲存學習成果與進度",
	} satisfies MessagesOf<typeof messages>,
} satisfies Translation;
