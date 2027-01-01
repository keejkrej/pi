// zh-Hans catalog for pi.learning.

import type { MessagesOf, Translation } from "@earendil-works/pi-roam/v1";
import type { messages } from "@earendil-works/pi-roam/v1/learning";

export const catalog = {
	namespace: "pi.learning",
	locale: "zh-Hans",
	messages: {
		title: "学习工具",
		note: "只有受信任的私密会话可以使用这些工具。只有学习会话可以保存更改。",
		hidden: "已在此处禁用学习工具。",
		history: "分析对话历史",
		recall: "读取记忆和技能",
		pending: "读取下一批消息",
		record: "保存学习成果和进度",
	} satisfies MessagesOf<typeof messages>,
} satisfies Translation;
