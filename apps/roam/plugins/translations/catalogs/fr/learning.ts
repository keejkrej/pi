// fr catalog for pi.learning.

import type { MessagesOf, Translation } from "@earendil-works/pi-roam/v1";
import type { messages } from "@earendil-works/pi-roam/v1/learning";

export const catalog = {
	namespace: "pi.learning",
	locale: "fr",
	messages: {
		title: "Outils d’apprentissage",
		note: "Seules les sessions privées de confiance peuvent utiliser ces outils. Seule la session d’apprentissage peut enregistrer des modifications.",
		hidden: "Les outils d’apprentissage sont désactivés ici.",
		history: "Analyser l’historique des conversations",
		recall: "Lire les souvenirs et les compétences",
		pending: "Lire le lot suivant",
		record: "Enregistrer les acquis et la progression",
	} satisfies MessagesOf<typeof messages>,
} satisfies Translation;
