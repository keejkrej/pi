// ko catalog for pi.learning.

import type { MessagesOf, Translation } from "@earendil-works/pi-roam/v1";
import type { messages } from "@earendil-works/pi-roam/v1/learning";

export const catalog = {
	namespace: "pi.learning",
	locale: "ko",
	messages: {
		title: "학습 도구",
		note: "신뢰하는 비공개 세션만 이 도구를 사용할 수 있습니다. 학습 세션만 변경 사항을 저장할 수 있습니다.",
		hidden: "여기서는 학습 도구를 사용할 수 없습니다.",
		history: "대화 기록 분석",
		recall: "메모리와 스킬 읽기",
		pending: "다음 메시지 묶음 읽기",
		record: "학습 결과와 진행 상황 저장",
	} satisfies MessagesOf<typeof messages>,
} satisfies Translation;
