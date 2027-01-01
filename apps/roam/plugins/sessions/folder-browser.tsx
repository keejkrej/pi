// A directory in the location menu. Opening a row descends, only Use commits the folder.
import { parentPath, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { FolderListing, messages } from "@earendil-works/pi-roam/v1/files";
import {
	ArrowUpwardIcon,
	CheckIcon,
	type CommandResult,
	ErrorLine,
	FolderIcon,
	useAction,
	useHeld,
	useMessages,
	useMessageText,
	useScreenId,
	VisibilityIcon,
	VisibilityOffIcon,
} from "@earendil-works/pi-roam/v1/web";
import { CommandGroup, CommandItem } from "@earendil-works/pi-roam/v1/web/commands";
import { useState } from "react";

const READ = ["entries", "status"] as const;

/** List the machine's folders in pages, including paths beyond the autocomplete limit. */
export function FolderBrowser({
	workspace,
	machine,
	path,
	label,
	onOpen,
	onUse,
}: {
	readonly workspace: WorkspaceId;
	readonly machine: MachineId;
	readonly path: string;
	readonly label: string;
	readonly onOpen: (folder: string) => () => void;
	readonly onUse: () => CommandResult;
}) {
	const { t } = useMessages(messages);
	const text = useMessageText();
	const screen = useScreenId();
	const [hidden, setHidden] = useState(false);
	const listing = useHeld(FolderListing, { workspace, machine, path, folders: true, hidden, screen }, READ);
	const held = listing.kind === "ready" ? listing.held : undefined;
	const action = useAction(held);
	const parent = parentPath(path);
	const status = held?.data.status;
	const failure =
		listing.kind === "failed"
			? listing.error
			: listing.kind === "unavailable"
				? listing.why
				: status?.kind === "failed"
					? status.message
						? text(status.message)
						: status.details
					: undefined;
	const entries = held?.data.entries;
	return (
		<CommandGroup title={messages.message("pickFolder")}>
			<CommandItem icon={CheckIcon} onPick={onUse} title={t("useFolder", label)} />
			{parent === undefined || parent === path ? null : (
				<CommandItem icon={ArrowUpwardIcon} title=".." hint={parent} onContinue={onOpen(parent)} />
			)}
			<ErrorLine text={failure ?? action.error} />
			{status?.kind === "failed" && held ? (
				<CommandItem
					disabled={action.pending}
					title={t("retry")}
					onContinue={() => void action.run((ctx) => held.plain.refresh({}, ctx))}
				/>
			) : null}
			{listing.kind === "loading" || status?.kind === "reading" ? (
				<CommandItem disabled title={t("loading")} onContinue={() => {}} />
			) : null}
			{entries?.rows.map((entry) => (
				<CommandItem
					key={entry.path}
					title={entry.name}
					icon={FolderIcon}
					hint="›"
					onContinue={onOpen(entry.path)}
				/>
			))}
			{entries?.moreAfter && held ? (
				<CommandItem
					disabled={action.pending}
					title={t(action.pending ? "loading" : "more")}
					onContinue={() => void action.run((ctx) => held.plain.more({}, ctx))}
				/>
			) : null}
			{status?.kind === "read" && status.count === 0 ? (
				<CommandItem disabled title={t("noFolders")} onContinue={() => {}} />
			) : null}
			<CommandItem
				icon={hidden ? VisibilityOffIcon : VisibilityIcon}
				title={t(hidden ? "hideHidden" : "showHidden")}
				onContinue={() => setHidden(!hidden)}
			/>
		</CommandGroup>
	);
}
