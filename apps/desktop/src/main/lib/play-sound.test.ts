import { describe, expect, it } from "bun:test";
import { getPlaySoundCommand } from "./play-sound";

describe("getPlaySoundCommand", () => {
	it("uses afplay with a 0-1 volume on macOS", () => {
		expect(getPlaySoundCommand("darwin", "/s/ping.mp3", 50)).toEqual({
			command: "afplay",
			args: ["-v", "0.5", "/s/ping.mp3"],
		});
	});

	it("uses paplay with a 0-65536 volume on Linux", () => {
		expect(getPlaySoundCommand("linux", "/s/ping.mp3", 50)).toEqual({
			command: "paplay",
			args: ["--volume", "32768", "/s/ping.mp3"],
		});
	});

	it("plays through PowerShell on Windows and passes the path out of band", () => {
		const path = "C:\\Users\\a'b\\ping $(x).mp3";
		const { command, args, env } = getPlaySoundCommand("win32", path, 25);

		expect(command).toBe("powershell.exe");
		expect(env).toEqual({ PARADEV_SOUND_PATH: path });
		const script = args.at(-1) ?? "";
		expect(script).toContain("$p.Volume = 0.25");
		expect(script).toContain("$env:PARADEV_SOUND_PATH");
		expect(args.join(" ")).not.toContain(path);
	});

	it("clamps the volume", () => {
		expect(getPlaySoundCommand("darwin", "/s.mp3", 250).args[1]).toBe("1");
		expect(getPlaySoundCommand("darwin", "/s.mp3", -5).args[1]).toBe("0");
	});
});
