import type { Meta, StoryObj } from "@storybook/react-vite";
import type {
	ProviderDescriptor,
	ProviderSnapshot,
} from "@superset/shared/chat-providers";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { type ContextType, type ReactNode, useState } from "react";
import { chatProvidersQueryKey } from "renderer/hooks/useChatProviders";
import { LocalHostServiceContext } from "renderer/routes/_authenticated/providers/LocalHostServiceProvider";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { ChatAgentMarketplace } from "./ChatAgentMarketplace";

const HOST_URL = "http://127.0.0.1:51741";
const ORGANIZATION_ID = "story-organization";

type LocalHost = NonNullable<ContextType<typeof LocalHostServiceContext>>;

const LOCAL_HOST: LocalHost = {
	machineId: "story-machine",
	activeHostUrl: HOST_URL,
	activeOrganizationId: ORGANIZATION_ID,
	activeOrganizationName: "Acme",
	hostServiceStatus: "running",
	waitForHostReady: async () => HOST_URL,
};

function provider(
	overrides: Partial<ProviderDescriptor> = {},
): ProviderDescriptor {
	return {
		id: "acme-agent",
		harness: "acme-agent",
		label: "Acme Agent",
		version: "1.2.0",
		description: "Chat with the Acme coding agent from its publisher.",
		publisher: "acme",
		capabilities: ["chat", "models", "resume", "tools"],
		access: ["workspace", "workspaceWrite", "process", "vendorNetwork"],
		binary: "acme",
		minVersion: "2.0.0",
		source: "installed",
		state: "ready",
		digest:
			"sha256:1111111111111111111111111111111111111111111111111111111111111111",
		...overrides,
	};
}

const readySnapshot: ProviderSnapshot = {
	revision: "story-revision",
	canManage: true,
	providers: [
		provider(),
		provider({
			id: "new-agent",
			harness: "new-agent",
			label: "New Unknown Agent",
			publisher: "community",
			source: "catalog",
			state: "available",
			version: "0.4.0",
			digest:
				"sha256:2222222222222222222222222222222222222222222222222222222222222222",
		}),
	],
};

interface MarketplaceHost {
	host: LocalHost;
	snapshot: ProviderSnapshot | null;
}

function MarketplaceProvider({
	host,
	snapshot,
	children,
}: MarketplaceHost & { children: ReactNode }) {
	const [queryClient] = useState(() => {
		const client = new QueryClient({
			defaultOptions: {
				queries: { staleTime: Number.POSITIVE_INFINITY, retry: false },
			},
		});
		if (snapshot && host.activeHostUrl) {
			client.setQueryData(
				chatProvidersQueryKey(host.activeHostUrl, host.activeOrganizationId),
				snapshot,
			);
		}
		return client;
	});
	return (
		<QueryClientProvider client={queryClient}>
			<LocalHostServiceContext.Provider value={host}>
				{children}
			</LocalHostServiceContext.Provider>
		</QueryClientProvider>
	);
}

const meta = {
	component: ChatAgentMarketplace,
	parameters: {
		marketplace: {
			host: LOCAL_HOST,
			snapshot: readySnapshot,
		} satisfies MarketplaceHost,
	},
	decorators: [
		(Story, { parameters }) => {
			const marketplace = parameters.marketplace as MarketplaceHost;
			return (
				<MarketplaceProvider {...marketplace}>
					<div className="w-[860px]">
						<Story />
					</div>
				</MarketplaceProvider>
			);
		},
	],
} satisfies Meta<typeof ChatAgentMarketplace>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Closed: Story = {
	play: async ({ canvasElement }) => {
		const canvas = within(canvasElement);
		await expect(
			canvas.getByRole("heading", { name: "Chat Agent Marketplace" }),
		).toBeVisible();
		await expect(
			canvas.getByRole("button", { name: "Open Chat Agent Marketplace" }),
		).toBeEnabled();
		await expect(canvas.queryByText("Available to install")).toBeNull();
		await expect(canvas.queryByText("Acme Agent")).toBeNull();
	},
};

export const Open: Story = {
	play: async ({ canvasElement }) => {
		const canvas = within(canvasElement);
		await userEvent.click(
			canvas.getByRole("button", { name: "Open Chat Agent Marketplace" }),
		);
		await waitFor(() =>
			expect(canvas.getByText("Acme Agent")).toBeVisible(),
		);
		await expect(
			canvas.getByRole("heading", { name: "Available to install" }),
		).toBeVisible();
		await userEvent.click(canvas.getByRole("button", { name: "Close" }));
		await waitFor(() =>
			expect(canvas.queryByText("Available to install")).toBeNull(),
		);
	},
};

export const LegacyHost: Story = {
	parameters: {
		marketplace: {
			host: LOCAL_HOST,
			snapshot: {
				revision: "legacy",
				canManage: false,
				providers: [],
			} satisfies ProviderSnapshot,
		} satisfies MarketplaceHost,
	},
	play: async ({ canvasElement }) => {
		const canvas = within(canvasElement);
		await userEvent.click(
			canvas.getByRole("button", { name: "Open Chat Agent Marketplace" }),
		);
		await waitFor(() =>
			expect(
				canvas.getByText(/does not support downloadable providers/),
			).toBeVisible(),
		);
	},
};

export const HostUnavailable: Story = {
	parameters: {
		marketplace: {
			host: {
				...LOCAL_HOST,
				activeHostUrl: null,
				hostServiceStatus: "stopped",
				waitForHostReady: async () => null,
			},
			snapshot: null,
		} satisfies MarketplaceHost,
	},
	play: async ({ canvasElement }) => {
		const canvas = within(canvasElement);
		await userEvent.click(
			canvas.getByRole("button", { name: "Open Chat Agent Marketplace" }),
		);
		await waitFor(() =>
			expect(
				canvas.getAllByText(/Cannot load agent settings/).length,
			).toBeGreaterThan(0),
		);
	},
};
