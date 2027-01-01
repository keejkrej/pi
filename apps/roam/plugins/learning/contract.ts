// Switches for the session tools. Server admission separately checks which workers are trusted.
import { toolSwitches } from "@earendil-works/pi-roam/v1/harness";
import { learningPlugin } from "./plugin.ts";

export { messages } from "./messages.ts";

/** Agent operations in the order they are offered. */
export const LEARNING_SWITCHES = ["history", "recall", "pending", "record"] as const;

/** A place may turn off the whole set or any one tool. */
export const LearningToolsKind = learningPlugin.thing("tools", toolSwitches(LEARNING_SWITCHES, "Learning tools"));
