// Parse only pi-env frame headers and operation names. Keep command text, contents and credentials out of the audit log.
export function frames(onFrame, sync = false) {
	let buffer = Buffer.alloc(0);
	return (chunk) => {
		buffer = buffer.length ? Buffer.concat([buffer, chunk]) : chunk;
		if (sync) {
			const at = buffer.indexOf(10);
			if (at < 0) {
				if (buffer.length > 1024) throw Error("bad sync");
				return;
			}
			buffer = buffer.subarray(at + 1);
			sync = false;
		}
		while (buffer.length >= 4) {
			const end = buffer.readUInt32BE() + 4;
			if (end < 13 || end > 16777220) throw Error("invalid frame");
			if (buffer.length < end) break;
			const type = buffer[4],
				id = buffer.readUInt32BE(5),
				size = buffer.readUInt32BE(9);
			if (size > end - 13) throw Error("invalid metadata");
			if (type === 1) {
				const { op } = JSON.parse(buffer.toString("utf8", 13, 13 + size));
				onFrame(id, /^[a-zA-Z]{1,48}$/.test(op) ? op : "other", end);
			} else if (type === 2 || type === 3 || type === 5)
				onFrame(id, { 2: "result", 3: "error", 5: "cancel" }[type], end);
			buffer = buffer.subarray(end);
		}
	};
}
