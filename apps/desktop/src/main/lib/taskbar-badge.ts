export const TASKBAR_BADGE_SIZE = 32;

const BADGE_BGR: [number, number, number] = [0x4d, 0x48, 0xe5];
const TEXT_BGR: [number, number, number] = [0xff, 0xff, 0xff];

const GLYPHS: Record<string, string[]> = {
	"1": ["  #  ", " ##  ", "  #  ", "  #  ", "  #  ", "  #  ", " ### "],
	"2": [" ### ", "#   #", "    #", "   # ", "  #  ", " #   ", "#####"],
	"3": ["#####", "   # ", "  #  ", "   # ", "    #", "#   #", " ### "],
	"4": ["   # ", "  ## ", " # # ", "#  # ", "#####", "   # ", "   # "],
	"5": ["#####", "#    ", "#### ", "    #", "    #", "#   #", " ### "],
	"6": ["  ## ", " #   ", "#    ", "#### ", "#   #", "#   #", " ### "],
	"7": ["#####", "    #", "   # ", "  #  ", " #   ", " #   ", " #   "],
	"8": [" ### ", "#   #", "#   #", " ### ", "#   #", "#   #", " ### "],
	"9": [" ### ", "#   #", "#   #", " ####", "    #", "   # ", " ##  "],
	"+": ["     ", "  #  ", "  #  ", "#####", "  #  ", "  #  ", "     "],
};
const GLYPH_WIDTH = 5;
const GLYPH_HEIGHT = 7;

/** Text for the taskbar badge, "" for a plain dot, or null to clear it. */
export function getTaskbarBadgeText(
	count: number,
	dot: boolean,
): string | null {
	if (count > 9) return "9+";
	if (count > 0) return String(Math.floor(count));
	return dot ? "" : null;
}

function isGlyphPixel(text: string, size: number, x: number, y: number) {
	if (!text) return false;
	const scale = text.length === 1 ? 3 : 2;
	const columns = text.length * GLYPH_WIDTH + (text.length - 1);
	const left = Math.floor((size - columns * scale) / 2);
	const top = Math.floor((size - GLYPH_HEIGHT * scale) / 2);
	const column = Math.floor((x - left) / scale);
	const row = Math.floor((y - top) / scale);
	if (x < left || y < top || row >= GLYPH_HEIGHT || column >= columns) {
		return false;
	}
	const charIndex = Math.floor(column / (GLYPH_WIDTH + 1));
	const glyphColumn = column % (GLYPH_WIDTH + 1);
	if (glyphColumn === GLYPH_WIDTH) return false;
	return GLYPHS[text[charIndex] ?? ""]?.[row]?.[glyphColumn] === "#";
}

/** A red disc with white text, as premultiplied BGRA for `nativeImage.createFromBitmap`. */
export function renderTaskbarBadge(
	text: string,
	size = TASKBAR_BADGE_SIZE,
): Buffer {
	const bitmap = Buffer.alloc(size * size * 4);
	const radius = size / 2;
	for (let y = 0; y < size; y++) {
		for (let x = 0; x < size; x++) {
			const distance = Math.hypot(x + 0.5 - radius, y + 0.5 - radius);
			const alpha = Math.max(0, Math.min(1, radius - distance));
			if (alpha === 0) continue;
			const color = isGlyphPixel(text, size, x, y) ? TEXT_BGR : BADGE_BGR;
			const offset = (y * size + x) * 4;
			bitmap[offset] = Math.round(color[0] * alpha);
			bitmap[offset + 1] = Math.round(color[1] * alpha);
			bitmap[offset + 2] = Math.round(color[2] * alpha);
			bitmap[offset + 3] = Math.round(alpha * 255);
		}
	}
	return bitmap;
}
