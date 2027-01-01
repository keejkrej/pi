// The model choice's picks (`model-choice.ts`, `useModelChoice`, its calls through `useAction`'s `overlap`) in a
// page: a second pick while the first one's call is still out goes at once, and the latest pick shows. What a pick
// shows over the saved choice: `model-choice.test.ts`; the picker in the page: `composer.test.ts`.

import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import { ChordError } from "@earendil-works/pi-roam/v1";
import type { ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import { ModelProvider } from "@earendil-works/pi-roam/v1/providers";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { type ComponentPage, componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { waitFor } from "@testing-library/dom";
import { type ShownModelChoice, useModelChoice } from "../model-choice.ts";

const provider = ids.thing("anthropic", ModelProvider);
const SAVED: ModelChoice = { provider, model: ids.model("haiku"), thinking: "off" };
const FIRST: ModelChoice = { provider, model: ids.model("sonnet"), thinking: "off" };
const SECOND: ModelChoice = { provider, model: ids.model("opus"), thinking: "off" };

/** The hook's answer as the latest render gave it. */
let shown: ShownModelChoice | undefined;

/** The picks the setter got, in order, each answered by the test. */
const picks: { readonly choice: ModelChoice; readonly take: () => void; readonly disconnect: () => void }[] = [];

/** Shows the saved choice with the picks' setter. */
function Picker() {
	shown = useModelChoice(
		SAVED,
		(choice) =>
			new Promise((resolve, reject) => {
				picks.push({
					choice,
					take: () => resolve(null),
					disconnect: () => reject(new ChordError({ code: "unavailable", message: "the link closed" })),
				});
			}),
		undefined,
	);
	return null;
}

describe("the model choice's picks", () => {
	let page: ComponentPage;

	beforeEach(async () => {
		shown = undefined;
		picks.length = 0;
		page = await componentPage({ builtIns: [] });
	});

	it("after a link loss writes only the latest model and thinking level", async () => {
		page.render(<Picker />);
		await waitFor(() => assert.ok(shown));
		shown!.choose(SECOND);
		await waitFor(() => assert.equal(shown!.chosen, SECOND));
		const high = { ...SECOND, thinking: "high" } as const;
		shown!.choose(high);
		await waitFor(() => assert.equal(picks.length, 2));
		for (const pick of picks) pick.disconnect();
		await waitFor(() => assert.equal(picks.length, 3));
		assert.deepEqual(picks[2]!.choice, high);
		picks[2]!.take();
		assert.deepEqual(shown!.chosen, high);
		assert.equal(shown!.notice, undefined);
	});

	// ERNDL-1793: picks overlap (`overlap`), never busy: the latest wins, as before.
	it("takes a second pick while the first is out: both go, in order, and the latest shows", async () => {
		page.render(<Picker />);
		await waitFor(() => assert.ok(shown !== undefined));
		shown!.choose(FIRST);
		await waitFor(() => assert.equal(picks.length, 1));
		shown!.choose(SECOND);
		await waitFor(() => assert.equal(picks.length, 2, "the second pick went with the first still out"));
		assert.deepEqual(
			picks.map(({ choice }) => choice.model),
			["sonnet", "opus"],
		);
		await waitFor(() => assert.equal(shown!.chosen?.model, "opus", "the latest pick shows"));
		for (const pick of picks) pick.take();
		assert.equal(shown!.notice, undefined, "no refusal");
		assert.deepEqual(page.errors, []);
	});
});
