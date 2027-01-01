// The learning tool switches in Settings.
import { learningPlugin } from "./plugin.ts";

/** Texts for personal history and knowledge access. */
export const messages = learningPlugin.messages({
	en: {
		title: "Learning tools",
		note: "Only trusted private sessions can use these tools. The learner alone can save changes.",
		hidden: "Learning tools are disabled here.",
		history: "Analyze conversation history",
		recall: "Read memories and skills",
		pending: "Read the next batch",
		record: "Save lessons and progress",
	},
});
