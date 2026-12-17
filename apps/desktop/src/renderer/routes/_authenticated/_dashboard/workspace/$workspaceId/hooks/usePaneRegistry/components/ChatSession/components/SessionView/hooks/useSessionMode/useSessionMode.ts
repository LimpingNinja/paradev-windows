import { useLingui } from "@lingui/react/macro";
import type { SessionClient } from "@superset/chat/client";
import { toast } from "@superset/ui/sonner";
import { useCallback, useEffect, useRef, useState } from "react";

type ModeChange = { client: SessionClient; unconfirmed: boolean };

export function useSessionMode({
	client,
	modeUnconfirmed,
	onModeChange,
}: {
	client: SessionClient;
	modeUnconfirmed?: boolean;
	onModeChange?: (modeId: string) => void;
}) {
	const { t } = useLingui();
	const latest = useRef<ModeChange | null>(null);
	const [change, setChange] = useState<ModeChange>();
	const unconfirmed =
		change?.client === client ? change.unconfirmed : modeUnconfirmed === true;
	useEffect(() => {
		return () => {
			if (latest.current?.client === client) latest.current = null;
		};
	}, [client]);
	const onSetMode = useCallback(
		(modeId: string) => {
			const request = { client, unconfirmed };
			latest.current = request;
			setChange(request);
			void client.setMode(modeId).then(
				() => {
					if (request !== latest.current) return;
					setChange(undefined);
					onModeChange?.(modeId);
				},
				() => {
					if (request !== latest.current) return;
					setChange({ client, unconfirmed: true });
					toast.error(t({ message: "Could not change the mode" }));
				},
			);
		},
		[client, onModeChange, t, unconfirmed],
	);
	return { onSetMode, modeUnconfirmed: unconfirmed };
}
