import type { ExternalApp } from "@superset/local-db";
import androidStudioIcon from "renderer/assets/app-icons/android-studio.svg";
import antigravityIcon from "renderer/assets/app-icons/antigravity.svg";
import appcodeIcon from "renderer/assets/app-icons/appcode.svg";
import clionIcon from "renderer/assets/app-icons/clion.svg";
import cursorIcon from "renderer/assets/app-icons/cursor.svg";
import datagripIcon from "renderer/assets/app-icons/datagrip.svg";
import devinIcon from "renderer/assets/app-icons/devin.png";
import explorerIcon from "renderer/assets/app-icons/explorer.svg";
import finderIcon from "renderer/assets/app-icons/finder.png";
import fleetIcon from "renderer/assets/app-icons/fleet.svg";
import ghosttyIcon from "renderer/assets/app-icons/ghostty.svg";
import golandIcon from "renderer/assets/app-icons/goland.svg";
import intellijIcon from "renderer/assets/app-icons/intellij.svg";
import itermIcon from "renderer/assets/app-icons/iterm.png";
import phpstormIcon from "renderer/assets/app-icons/phpstorm.svg";
import pycharmIcon from "renderer/assets/app-icons/pycharm.svg";
import riderIcon from "renderer/assets/app-icons/rider.svg";
import rubymineIcon from "renderer/assets/app-icons/rubymine.svg";
import rustroverIcon from "renderer/assets/app-icons/rustrover.svg";
import sublimeIcon from "renderer/assets/app-icons/sublime.svg";
import terminalIcon from "renderer/assets/app-icons/terminal.png";
import vscodeIcon from "renderer/assets/app-icons/vscode.svg";
import vscodeInsidersIcon from "renderer/assets/app-icons/vscode-insiders.svg";
import warpIcon from "renderer/assets/app-icons/warp.png";
import webstormIcon from "renderer/assets/app-icons/webstorm.svg";
import windowsTerminalIcon from "renderer/assets/app-icons/windows-terminal.svg";
import xcodeIcon from "renderer/assets/app-icons/xcode.svg";
import zedIcon from "renderer/assets/app-icons/zed.png";
import { PLATFORM } from "renderer/hotkeys/registry";
import type { Platform } from "renderer/hotkeys/types";

export interface OpenInExternalAppOption {
	id: ExternalApp;
	label: string;
	lightIcon: string;
	darkIcon: string;
	displayLabel?: string;
	/** Absent means every platform. */
	platforms?: Platform[];
}

const FILE_MANAGER_APP: Record<Platform, { label: string; icon: string }> = {
	mac: { label: "Finder", icon: finderIcon },
	windows: { label: "File Explorer", icon: explorerIcon },
	linux: { label: "Files", icon: finderIcon },
};

const SYSTEM_TERMINAL_APP: Record<Platform, { label: string; icon: string }> = {
	mac: { label: "Terminal", icon: terminalIcon },
	windows: { label: "Windows Terminal", icon: windowsTerminalIcon },
	linux: { label: "Terminal", icon: terminalIcon },
};

export function getPlatformAppOptions(
	options: OpenInExternalAppOption[],
	platform: Platform,
): OpenInExternalAppOption[] {
	return options
		.filter(
			(option) => !option.platforms || option.platforms.includes(platform),
		)
		.map((option) => withPlatformLabel(option, platform));
}

function withPlatformLabel(
	option: OpenInExternalAppOption,
	platform: Platform,
): OpenInExternalAppOption {
	const system =
		option.id === "finder"
			? FILE_MANAGER_APP[platform]
			: option.id === "terminal"
				? SYSTEM_TERMINAL_APP[platform]
				: null;
	if (!system) return option;
	return {
		...option,
		label: system.label,
		lightIcon: system.icon,
		darkIcon: system.icon,
	};
}

const ALL_FINDER_OPTIONS: OpenInExternalAppOption[] = [
	{
		id: "finder",
		label: "Finder",
		lightIcon: finderIcon,
		darkIcon: finderIcon,
	},
];

const ALL_IDE_OPTIONS: OpenInExternalAppOption[] = [
	{
		id: "cursor",
		label: "Cursor",
		lightIcon: cursorIcon,
		darkIcon: cursorIcon,
	},
	{
		id: "antigravity",
		label: "Antigravity",
		lightIcon: antigravityIcon,
		darkIcon: antigravityIcon,
	},
	{
		id: "devin",
		label: "Devin",
		lightIcon: devinIcon,
		darkIcon: devinIcon,
	},
	{ id: "zed", label: "Zed", lightIcon: zedIcon, darkIcon: zedIcon },
	{
		id: "sublime",
		label: "Sublime Text",
		lightIcon: sublimeIcon,
		darkIcon: sublimeIcon,
	},
	{
		id: "xcode",
		label: "Xcode",
		lightIcon: xcodeIcon,
		darkIcon: xcodeIcon,
		platforms: ["mac"],
	},
];

const ALL_TERMINAL_OPTIONS: OpenInExternalAppOption[] = [
	{
		id: "iterm",
		label: "iTerm",
		lightIcon: itermIcon,
		darkIcon: itermIcon,
		platforms: ["mac"],
	},
	{ id: "warp", label: "Warp", lightIcon: warpIcon, darkIcon: warpIcon },
	{
		id: "terminal",
		label: "Terminal",
		lightIcon: terminalIcon,
		darkIcon: terminalIcon,
	},
	{
		id: "ghostty",
		label: "Ghostty",
		lightIcon: ghosttyIcon,
		darkIcon: ghosttyIcon,
		platforms: ["mac", "linux"],
	},
];

const ALL_VSCODE_OPTIONS: OpenInExternalAppOption[] = [
	{
		id: "vscode",
		label: "Standard",
		lightIcon: vscodeIcon,
		darkIcon: vscodeIcon,
		displayLabel: "VS Code",
	},
	{
		id: "vscode-insiders",
		label: "Insiders",
		lightIcon: vscodeInsidersIcon,
		darkIcon: vscodeInsidersIcon,
		displayLabel: "VS Code Insiders",
	},
];

const ALL_JETBRAINS_OPTIONS: OpenInExternalAppOption[] = [
	{
		id: "intellij",
		label: "IntelliJ IDEA",
		lightIcon: intellijIcon,
		darkIcon: intellijIcon,
	},
	{
		id: "webstorm",
		label: "WebStorm",
		lightIcon: webstormIcon,
		darkIcon: webstormIcon,
	},
	{
		id: "pycharm",
		label: "PyCharm",
		lightIcon: pycharmIcon,
		darkIcon: pycharmIcon,
	},
	{
		id: "phpstorm",
		label: "PhpStorm",
		lightIcon: phpstormIcon,
		darkIcon: phpstormIcon,
	},
	{
		id: "rubymine",
		label: "RubyMine",
		lightIcon: rubymineIcon,
		darkIcon: rubymineIcon,
	},
	{
		id: "goland",
		label: "GoLand",
		lightIcon: golandIcon,
		darkIcon: golandIcon,
	},
	{ id: "clion", label: "CLion", lightIcon: clionIcon, darkIcon: clionIcon },
	{ id: "rider", label: "Rider", lightIcon: riderIcon, darkIcon: riderIcon },
	{
		id: "datagrip",
		label: "DataGrip",
		lightIcon: datagripIcon,
		darkIcon: datagripIcon,
	},
	{
		id: "appcode",
		label: "AppCode",
		lightIcon: appcodeIcon,
		darkIcon: appcodeIcon,
		platforms: ["mac"],
	},
	{ id: "fleet", label: "Fleet", lightIcon: fleetIcon, darkIcon: fleetIcon },
	{
		id: "rustrover",
		label: "RustRover",
		lightIcon: rustroverIcon,
		darkIcon: rustroverIcon,
	},
	{
		id: "android-studio",
		label: "Android Studio",
		lightIcon: androidStudioIcon,
		darkIcon: androidStudioIcon,
	},
];

export const FINDER_OPTIONS = getPlatformAppOptions(
	ALL_FINDER_OPTIONS,
	PLATFORM,
);
export const IDE_OPTIONS = getPlatformAppOptions(ALL_IDE_OPTIONS, PLATFORM);
export const TERMINAL_OPTIONS = getPlatformAppOptions(
	ALL_TERMINAL_OPTIONS,
	PLATFORM,
);
export const VSCODE_OPTIONS = getPlatformAppOptions(
	ALL_VSCODE_OPTIONS,
	PLATFORM,
);
export const JETBRAINS_OPTIONS = getPlatformAppOptions(
	ALL_JETBRAINS_OPTIONS,
	PLATFORM,
);

export const APP_OPTIONS: OpenInExternalAppOption[] = [
	...FINDER_OPTIONS,
	...IDE_OPTIONS,
	...TERMINAL_OPTIONS,
];

// Unfiltered, so an app id persisted on another platform still resolves.
const ALL_APP_OPTIONS: OpenInExternalAppOption[] = [
	...ALL_FINDER_OPTIONS,
	...ALL_IDE_OPTIONS,
	...ALL_TERMINAL_OPTIONS,
	...ALL_VSCODE_OPTIONS,
	...ALL_JETBRAINS_OPTIONS,
].map((option) => withPlatformLabel(option, PLATFORM));

export const getAppOption = (
	id: ExternalApp,
): OpenInExternalAppOption | undefined =>
	ALL_APP_OPTIONS.find((app) => app.id === id);
