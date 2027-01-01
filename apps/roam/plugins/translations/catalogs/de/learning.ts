// de catalog for pi.learning.

import type { MessagesOf, Translation } from "@earendil-works/pi-roam/v1";
import type { messages } from "@earendil-works/pi-roam/v1/learning";

export const catalog = {
	namespace: "pi.learning",
	locale: "de",
	messages: {
		title: "Lernwerkzeuge",
		note: "Nur vertrauenswürdige private Sitzungen können diese Werkzeuge nutzen. Nur die Lernsitzung kann Änderungen speichern.",
		hidden: "Lernwerkzeuge sind hier deaktiviert.",
		history: "Unterhaltungen analysieren",
		recall: "Erinnerungen und Skills lesen",
		pending: "Nächste Nachrichten lesen",
		record: "Erkenntnisse und Fortschritt speichern",
	} satisfies MessagesOf<typeof messages>,
} satisfies Translation;
