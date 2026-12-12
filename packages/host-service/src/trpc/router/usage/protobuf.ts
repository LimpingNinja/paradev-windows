export function readVarint(
	bytes: Uint8Array,
	cursor: { value: number },
	maxBits = 53,
): number | null {
	let value = 0;
	let shift = 0;
	while (cursor.value < bytes.length && shift < maxBits) {
		const byte = bytes[cursor.value++];
		if (byte === undefined) return null;
		value += (byte & 0x7f) * 2 ** shift;
		if ((byte & 0x80) === 0) return value;
		shift += 7;
	}
	return null;
}

export function readFields(bytes: Buffer) {
	const fields = new Map<number, number | Buffer>();
	const cursor = { value: 0 };
	function next() {
		const value = readVarint(bytes, cursor);
		if (value === null || !Number.isSafeInteger(value))
			throw new Error("Invalid varint");
		return value;
	}
	while (cursor.value < bytes.length) {
		const tag = next();
		const field = Math.floor(tag / 8);
		if (!field) throw new Error("Invalid field");
		switch (tag & 7) {
			case 0: {
				const value = readVarint(bytes, cursor, 64);
				if (value === null) throw new Error("Invalid varint");
				fields.set(field, value);
				break;
			}
			case 1:
				cursor.value += 8;
				break;
			case 2: {
				const length = next();
				fields.set(field, bytes.subarray(cursor.value, cursor.value + length));
				cursor.value += length;
				break;
			}
			case 5:
				cursor.value += 4;
				break;
			default:
				throw new Error("Unsupported wire type");
		}
		if (cursor.value > bytes.length) throw new Error("Truncated message");
	}
	return fields;
}
