// Use the same settings sections and terminal controls as other machines.
import { Button } from "@earendil-works/elanor-react";
import { defineFacet } from "@earendil-works/pi-roam/v1";
import { messages } from "@earendil-works/pi-roam/v1/environments";
import {
	ComputerIcon,
	ErrorLine,
	type ThingSettingsProps,
	thingPage,
	useAction,
	useHeld,
	ValueRow,
} from "@earendil-works/pi-roam/v1/web";
import { MachineSettingsExtras } from "@earendil-works/pi-roam/v1/web/environments";
import { profileRow } from "@earendil-works/pi-roam/v1/web/preferences";
import { useState } from "react";
import { BoatPower, Device, GitHubSetup } from "./contract.ts";
import { boat } from "./plugin.ts";
export default defineFacet((_host, self) => {
	profileRow(self, { slot: "profile", part: boat.id("github-profile"), component: GitHubRow });
	profileRow(self, { slot: "profile", part: boat.id("boat-power"), component: PowerRow });
	thingPage(self, Device, {
		title: messages.message("machines"),
		icon: ComputerIcon,
		views: [],
		configuration: true,
		settings: { component: Settings },
	});
});
function Settings({ workspace, thing, readOnly }: ThingSettingsProps<typeof Device>) {
	return <MachineSettingsExtras machine={thing} readOnly={readOnly} workspace={workspace} />;
}

function GitHubRow() {
	const hold = useHeld(GitHubSetup, {}, []);
	const action = useAction();
	if (hold.kind !== "ready") return null;
	const connect = () =>
		void action.run(async (ctx) => {
			const ticket = await hold.held.plain.ticket({}, ctx);
			const response = await fetch("/_boat/github/open", {
				method: "POST",
				headers: { authorization: `Bearer ${ticket}` },
				redirect: "error",
				signal: ctx.abortSignal,
			});
			if (!response.ok) throw Error("GitHub setup expired. Try again.");
			window.location.assign("/_boat/github");
		});
	return (
		<ValueRow
			label="GitHub for Boat"
			control={
				<>
					<Button hierarchy="secondary" onClick={connect}>
						Connect GitHub
					</Button>
					<ErrorLine text={action.error} />
				</>
			}
		/>
	);
}

function PowerRow() {
	const hold = useHeld(BoatPower, {}, []);
	const action = useAction();
	const [started, setStarted] = useState(false);
	if (hold.kind !== "ready") return null;
	const wake = () =>
		void action.run(async (ctx) => {
			setStarted(false);
			await hold.held.plain.wake({}, ctx);
			setStarted(true);
		});
	return (
		<ValueRow
			label="Boat sandbox"
			control={
				<>
					<Button hierarchy="secondary" onClick={wake}>
						{action.pending ? "Waking…" : started ? "Boat connected" : "Wake Boat"}
					</Button>
					<ErrorLine text={action.error} />
				</>
			}
		/>
	);
}
