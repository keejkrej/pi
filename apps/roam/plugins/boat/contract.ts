// Enrolled devices use the standard picker and machine permission model.
import { admin, editor, method, obj, Server, str } from "@earendil-works/pi-roam/v1";
import { Machine } from "@earendil-works/pi-roam/v1/environments";
import { boat } from "./plugin.ts";
export const Device = boat.thing("device", {
	implements: Machine,
	version: 1,
	placeAtLeast: { people: editor, agents: admin },
	input: obj({}),
	ticks: {},
});

/** A single-use owner ticket opens the GitHub setup page on this hub. */
export const GitHubSetup = boat.remote("github", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	methods: { ticket: method(obj({}), str()) },
});

/** Owner action for browsing Boat folders before the first session starts. */
export const BoatPower = boat.remote("power", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	methods: { wake: method(obj({})) },
});
