// es catalog for pi.learning.

import type { MessagesOf, Translation } from "@earendil-works/pi-roam/v1";
import type { messages } from "@earendil-works/pi-roam/v1/learning";

export const catalog = {
	namespace: "pi.learning",
	locale: "es",
	messages: {
		title: "Herramientas de aprendizaje",
		note: "Solo las sesiones privadas de confianza pueden usar estas herramientas. Solo la sesión de aprendizaje puede guardar cambios.",
		hidden: "Las herramientas de aprendizaje están desactivadas aquí.",
		history: "Analizar el historial de conversaciones",
		recall: "Leer recuerdos y habilidades",
		pending: "Leer el siguiente lote",
		record: "Guardar lo aprendido y el progreso",
	} satisfies MessagesOf<typeof messages>,
} satisfies Translation;
