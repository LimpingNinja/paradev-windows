import { useMemo } from "react";
import { formatHotkeyDisplay } from "../../display";
import { HOTKEYS, type HotkeyId, PLATFORM } from "../../registry";
import { useHotkeyOverridesStore } from "../../stores/hotkeyOverridesStore";
import { useEffectiveLayoutMap } from "../../stores/keyboardPreferencesStore";
import type { HotkeyDisplay, ShortcutBinding } from "../../types";
import { bindingToDispatchChord } from "../../utils/binding";
import { useBinding } from "../useBinding";

export function useHotkeyDisplay(id: string): HotkeyDisplay {
	const binding = useBinding(id as Parameters<typeof useBinding>[0]);
	const layoutMap = useEffectiveLayoutMap();
	const chord = bindingToDispatchChord(binding, layoutMap);
	return useMemo(
		() => formatHotkeyDisplay(chord, PLATFORM, layoutMap),
		[chord, layoutMap],
	);
}

/**
 * Format an arbitrary binding (e.g. one captured during recording, before
 * it's saved) with layout-aware glyphs. Use this when you have a
 * ShortcutBinding but no registered hotkey id — most callers should use
 * {@link useHotkeyDisplay} via the hotkey id.
 */
export function useFormatBinding(
	binding: ShortcutBinding | null,
): HotkeyDisplay {
	const layoutMap = useEffectiveLayoutMap();
	const chord = bindingToDispatchChord(binding, layoutMap);
	return useMemo(
		() => formatHotkeyDisplay(chord, PLATFORM, layoutMap),
		[chord, layoutMap],
	);
}

/** Displays for several hotkeys at once. Pass a module-level array so the memo holds. */
export function useHotkeyDisplays(ids: readonly HotkeyId[]): HotkeyDisplay[] {
	const overrides = useHotkeyOverridesStore((state) => state.overrides);
	const layoutMap = useEffectiveLayoutMap();
	return useMemo(
		() =>
			ids.map((id) => {
				const binding =
					id in overrides
						? (overrides[id] ?? null)
						: (HOTKEYS[id]?.key ?? null);
				return formatHotkeyDisplay(
					bindingToDispatchChord(binding, layoutMap),
					PLATFORM,
					layoutMap,
				);
			}),
		[ids, overrides, layoutMap],
	);
}
