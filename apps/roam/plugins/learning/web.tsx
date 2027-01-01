// Use the same inherited settings and per-tool switches as the docs plugin.
import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { CheckRow, DescriptionIcon } from "@earendil-works/pi-roam/v1/web";
import { switchesPage } from "@earendil-works/pi-roam/v1/web/harness";
import { LEARNING_SWITCHES, LearningToolsKind, messages } from "./contract.ts";

export default defineFacet((_host, self) => {
	self.contribute(Translations, messages.translations);
	switchesPage(self, LearningToolsKind, {
		makeRow: CheckRow,
		icon: DescriptionIcon,
		title: messages.message("title"),
		note: messages.message("note"),
		hiddenLine: messages.message("hidden"),
		switches: LEARNING_SWITCHES,
		labels: {
			history: { label: messages.message("history") },
			recall: { label: messages.message("recall") },
			pending: { label: messages.message("pending") },
			record: { label: messages.message("record") },
		},
	});
});
