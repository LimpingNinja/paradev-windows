import type { ChildProcess } from "node:child_process";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { win32 } from "node:path";

interface PlaySoundCallbacks {
	onComplete?: () => void;
	isCanceled?: () => boolean;
	onProcessChange?: (process: ChildProcess) => void;
}

interface PlaySoundCommand {
	command: string;
	args: string[];
	env?: Record<string, string>;
}

const WINDOWS_SOUND_PATH_ENV = "PARADEV_SOUND_PATH";

// MediaPlayer plays on its own thread, so the script waits for the clip length.
// The path goes through the environment so no quoting can break the script.
const windowsPlayScript = (volume: number) =>
	[
		"Add-Type -AssemblyName PresentationCore",
		"$p = New-Object System.Windows.Media.MediaPlayer",
		`$p.Volume = ${volume}`,
		`$p.Open([Uri]$env:${WINDOWS_SOUND_PATH_ENV})`,
		"$t = 0",
		"while (-not $p.NaturalDuration.HasTimeSpan -and $t -lt 50) { Start-Sleep -Milliseconds 100; $t++ }",
		"$p.Play()",
		"$ms = if ($p.NaturalDuration.HasTimeSpan) { [int]$p.NaturalDuration.TimeSpan.TotalMilliseconds + 200 } else { 10000 }",
		"Start-Sleep -Milliseconds $ms",
		"$p.Close()",
	].join("; ");

export function getPlaySoundCommand(
	platform: NodeJS.Platform,
	soundPath: string,
	volume: number,
): PlaySoundCommand {
	const volumeDecimal = Math.max(0, Math.min(100, volume)) / 100;

	if (platform === "darwin") {
		return {
			command: "afplay",
			args: ["-v", volumeDecimal.toString(), soundPath],
		};
	}

	if (platform === "win32") {
		return {
			command: "powershell.exe",
			args: [
				"-NoProfile",
				"-NonInteractive",
				"-ExecutionPolicy",
				"Bypass",
				"-Command",
				windowsPlayScript(volumeDecimal),
			],
			env: { [WINDOWS_SOUND_PATH_ENV]: win32.resolve(soundPath) },
		};
	}

	// paplay --volume accepts 0-65536 (65536 = 100%)
	return {
		command: "paplay",
		args: ["--volume", Math.round(volumeDecimal * 65536).toString(), soundPath],
	};
}

/**
 * Plays a sound file at the given volume using platform-specific commands.
 * Returns the primary ChildProcess, or null if playback was skipped.
 *
 * macOS uses afplay, Windows a PowerShell MediaPlayer, and Linux paplay with
 * an aplay fallback.
 */
export function playSoundFile(
	soundPath: string,
	volume: number = 100,
	callbacks?: PlaySoundCallbacks,
	platform: NodeJS.Platform = process.platform,
): ChildProcess | null {
	if (!existsSync(soundPath)) {
		console.warn(`[play-sound] Sound file not found: ${soundPath}`);
		return null;
	}

	const { command, args, env } = getPlaySoundCommand(
		platform,
		soundPath,
		volume,
	);

	if (command !== "paplay") {
		return execFile(
			command,
			args,
			{ windowsHide: true, env: env ? { ...process.env, ...env } : undefined },
			() => callbacks?.onComplete?.(),
		);
	}

	return execFile(command, args, (error) => {
		if (error) {
			if (callbacks?.isCanceled?.()) {
				callbacks?.onComplete?.();
				return;
			}
			if (volume === 0) {
				callbacks?.onComplete?.();
				return;
			}
			const fallback = execFile("aplay", [soundPath], () =>
				callbacks?.onComplete?.(),
			);
			callbacks?.onProcessChange?.(fallback);
			return;
		}
		callbacks?.onComplete?.();
	});
}
