export type AppIconVariant = "stable" | "canary" | "dev";

/** Icon file names to try in order; the last one is the stable icon. */
export function getAppIconFileCandidates(
	platform: NodeJS.Platform,
	variant: AppIconVariant,
): string[] {
	const extension = platform === "win32" ? "ico" : "png";
	const stable = `icon.${extension}`;
	if (variant === "stable") return [stable];
	return [`icon-${variant}.${extension}`, stable];
}
