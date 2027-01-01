// The folder picker (`location-picker.tsx`) opening the menu on its location page (`location-page.tsx`), with the
// commands and sessions plugins' page facets: with no This device, choose the machine before its folders and
// browse past the completion limit. A value on a machine gone offline never shows that machine's folders nor names This
// device for them; with none online the machines say so; recent folders and a home that can't be read say so, never
// "none" or "Connecting…" for good. The platform is Windows here, so `mod` is Ctrl.

// roam-test: plugins test/plugins/folder-box test/plugins/box-machine

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { appendedPath, pathParts } from "@earendil-works/pi-roam/v1";
import { Machine, ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import { FILES_PAGE, Files } from "@earendil-works/pi-roam/v1/files";
import type { Location } from "@earendil-works/pi-roam/v1/harness";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { waitFor } from "@testing-library/dom";
import { pickRow, menuRows as rows } from "../../../test/command-menu.ts";
import { homeFolder } from "../../../test/component-world.node.ts";
import { onPlatform } from "../../../test/platform.ts";
import { EditBox } from "../../../test/plugins/box-machine/contract.ts";
import { FolderBox, OfflineBox } from "../../../test/plugins/folder-box/contract.ts";
import { present, worldPage } from "../../../test/world-page.tsx";
import { LocationPickerView } from "../location-picker.tsx";
import { RecentFolders } from "../own.ts";
import { reachOffline } from "./folder-box.node.ts";

/** The picker in Team. The last folder on its online machine is the one the reader made a session in. */
async function opened(on: "box" | "offline" | "laptop" | "unreachable" | "large") {
	const { page, device, home, box } = await worldPage(
		{
			builtIns: ["commands", "sessions", "mentions", "transcript", "things", "preferences", "files", "environments"],
		},
		async ({ pi, team, thing, things, person }) => {
			const home = await homeFolder("");
			const device = ids.thing(
				(await things.placesIn(pi)).find((row) => row.kind === ThisDevice.name)!.thing,
				Machine,
			);
			if (on !== "laptop")
				await things.setSwitch({ workspace: team, item: { kind: "thing", thing: device }, shown: false });
			else await things.rename({ thing: device, name: "laptop" });
			// A box with no connector keeps its row while its home read fails. An offline box's failed connect
			// removes it from the usable ones.
			const kind = on === "box" || on === "large" ? FolderBox : on === "unreachable" ? EditBox : OfflineBox;
			const box = ids.thing(await thing(kind, "box"), Machine);
			if (on === "large") {
				await Promise.all(Array.from({ length: FILES_PAGE }, (_, index) => homeFolder(`box/folder${index}`)));
				await homeFolder("box/workspace/refs");
				await homeFolder("box/.private");
			}
			if (on === "offline" || on === "laptop") await reachOffline(box);
			if (on === "box" || on === "laptop") {
				const machine = on === "box" ? box : device;
				const folder = ids.folder(await homeFolder(on === "box" ? "box/recent" : "recent"));
				await things.makeWorkspace({
					kind: SessionWorkspace.name,
					workspace: team,
					name: "Recent",
					input: { location: { kind: "folder", location: { machine, folder } } },
					by: { kind: "person", person },
				});
			}
			return { home, device, box };
		},
	);
	const picked: Location[] = [];
	if (on === "unreachable") page.calls.refuseHolds(RecentFolders, "the recent folders are broken");
	const value = on === "laptop" ? { machine: box, folder: ids.folder(appendedPath(home, "box/work")!) } : null;
	page.render(
		<LocationPickerView
			look="pill"
			onChange={(location) => picked.push(location)}
			value={value}
			workspace={page.team}
		/>,
	);
	await page.user.click(await present("[data-sessions-location]"));
	await present("[data-command-menu]");
	await page.loaded();
	// Recent folders use the machine's separator, independent of the browser platform.
	return { page, home, device, box, picked, recent: `~${pathParts(home)!.rules.separator}recent` };
}

/** The hint of the menu's row titled `title`. */
const hint = (title: string) =>
	document.querySelector(`[data-command-menu] [data-command-row="${title}"]`)?.textContent ?? null;

describe("the folder picker's page", () => {
	onPlatform("Win32");

	// Page audit round 2 (sessions-subagents-1 P1): with no This device the sheet drew nothing.
	it("asks for the machine even with one remote, then shows only its folders", async () => {
		const { page, home, recent } = await opened("box");
		assert.deepEqual(rows(), ["box"]);
		await pickRow(page, "box");
		await waitFor(() => assert.equal(hint("Home"), `Home${appendedPath(home, "box")}`));
		assert.deepEqual(rows(), ["Home", recent, "Browse…"]);
	});

	it("browses past the first page, opens folders without picking, goes up and commits only Use", async () => {
		const { page, home, box, picked } = await opened("large");
		await pickRow(page, "box");
		await pickRow(page, "Browse…");
		await present('[data-command-row="Load more"]');
		assert.equal(rows().filter((title) => title.startsWith("folder")).length, FILES_PAGE);
		assert.equal(hint(".private"), null);
		await pickRow(page, "Load more");
		await pickRow(page, "workspace");
		await present('[data-command-row="refs"]');
		assert.deepEqual(picked, []);
		await pickRow(page, "refs");
		await present('[data-command-row="No folders here."]');
		await pickRow(page, "..");
		await present('[data-command-row="refs"]');
		assert.deepEqual(picked, []);
		const use = `Use ~${pathParts(home)!.rules.separator}workspace`;
		await page.user.click(await present(`[data-command-row="${CSS.escape(use)}"]`));
		await waitFor(() => assert.deepEqual(picked, [{ machine: box, folder: appendedPath(home, "box/workspace") }]));
	});

	// P1: the offline machine's folders stayed clickable, under "Folder on This device", and a pick sent that machine.
	it("never shows an offline machine's folders: This device's are, named so", async () => {
		const { page, home, device, picked, recent } = await opened("laptop");
		await waitFor(() => assert.equal(hint("Home"), `Home${home}`));
		assert.deepEqual(rows(), ["Home", recent, "Browse…", "box"], "none of box's folders");
		assert.equal(document.querySelector("[data-command-group]")?.firstElementChild?.textContent, "Folder on laptop");
		await page.user.click(await present(`[data-command-row="${CSS.escape(recent)}"]`));
		await waitFor(() => assert.deepEqual(picked, [{ machine: device, folder: appendedPath(home, "recent") }]));
	});

	it("says so when no machine the person may use is online", async () => {
		await opened("offline");
		await waitFor(() =>
			assert.equal(
				document.querySelector("[data-command-menu] [data-error-line]")?.textContent,
				"No machine you may work on here is online.",
			),
		);
		assert.deepEqual(rows(), ["box"], "the machine shown, not picked");
		assert.ok(hint("Home") === null);
	});

	// P5: a failed home read said "Connecting…" for good, failed recent folders showed as none.
	it("says why a home and the recent folders can't be read", async () => {
		const { page } = await opened("unreachable");
		await pickRow(page, "box");
		await waitFor(() => assert.ok(hint("Home")?.includes("This machine can't be reached now.")));
		const retries = () =>
			page.calls.log.filter(({ contract, method }) => contract === Files.name && method === "refresh");
		await waitFor(() => assert.equal(retries().length, 1));
		await pickRow(page, "Retry");
		await waitFor(() => assert.equal(retries().length, 2));
		await waitFor(() =>
			assert.equal(
				document.querySelector("[data-command-menu] [data-error-line]")?.textContent,
				"the recent folders are broken",
			),
		);
	});
});
