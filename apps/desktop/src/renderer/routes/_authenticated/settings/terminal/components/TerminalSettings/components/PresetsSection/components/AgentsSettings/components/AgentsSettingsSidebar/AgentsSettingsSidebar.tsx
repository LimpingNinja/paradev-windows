import {
	DndContext,
	type DragEndEvent,
	type DragStartEvent,
	KeyboardSensor,
	MouseSensor,
	TouchSensor,
	useSensor,
	useSensors,
} from "@dnd-kit/core";
import {
	SortableContext,
	useSortable,
	verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { Trans, useLingui } from "@lingui/react/macro";
import type { HostAgentConfig } from "@superset/host-service/settings";
import type { ProviderDescriptor } from "@superset/shared/chat-providers";
import { isCloudAgentId } from "@superset/shared/cloud-agent-launch";
import { FEATURE_FLAGS } from "@superset/shared/constants";
import type { HostAgentPreset } from "@superset/shared/host-agent-presets";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@superset/ui/dropdown-menu";
import { Separator } from "@superset/ui/separator";
import { cn } from "@superset/ui/utils";
import { Cloud, MoreHorizontal, Plus, Store } from "lucide-react";
import { useFeatureFlagEnabled } from "posthog-js/react";
import { Fragment, useId, useMemo, useRef, useState } from "react";
import { HiMagnifyingGlass } from "react-icons/hi2";
import { LuGripVertical } from "react-icons/lu";
import { AgentIcon } from "renderer/components/AgentIcon";
import {
	SettingsListSidebar,
	settingsListItemClass,
} from "renderer/routes/_authenticated/settings/components/SettingsListSidebar";
import type { ProviderSnapshotState } from "../../utils/providerForConfig";
import {
	groupAgentConfigs,
	reorderWithinGroup,
} from "./utils/groupAgentConfigs";
import { createSectionCollisionDetection } from "./utils/sectionCollisionDetection";

interface AgentsSettingsSidebarProps {
	configs: HostAgentConfig[];
	presets: HostAgentPreset[];
	providers?: readonly ProviderDescriptor[];
	providerSnapshotState?: ProviderSnapshotState;
	selectedAgentId: string | null;
	isCreatingCustomAgent?: boolean;
	isMarketplaceOpen?: boolean;
	onOpenMarketplace?: () => void;
	onSelectAgent: (id: string) => void;
	onAddAgent: (preset: HostAgentPreset) => void;
	onCreateCustomAgent: () => void;
	onReorder: (orderedIds: string[]) => void;
	onResetToDefaults: () => void;
	isAdding: boolean;
	isResetting: boolean;
}

interface AgentSection {
	id: string;
	title: string;
	groupIds: string[];
	rows: HostAgentConfig[];
	emptyText: string;
}

export function AgentsSettingsSidebar({
	configs,
	presets,
	providers = [],
	providerSnapshotState = "unknown",
	selectedAgentId,
	isCreatingCustomAgent = false,
	isMarketplaceOpen = false,
	onOpenMarketplace,
	onSelectAgent,
	onAddAgent,
	onCreateCustomAgent,
	onReorder,
	onResetToDefaults,
	isAdding,
	isResetting,
}: AgentsSettingsSidebarProps) {
	const { t } = useLingui();
	const [filter, setFilter] = useState("");
	const trimmed = filter.trim();
	const matchesFilter = (row: HostAgentConfig) =>
		trimmed === "" || row.label.toLowerCase().includes(trimmed.toLowerCase());

	const grouped = useMemo(
		() => groupAgentConfigs(configs, providers, providerSnapshotState),
		[configs, providers, providerSnapshotState],
	);
	const orderedIds = useMemo(() => configs.map((c) => c.id), [configs]);

	const sections: AgentSection[] = grouped.known
		? [
				{
					id: "chat",
					title: t({ message: "Chat Agents" }),
					groupIds: grouped.chat.map((c) => c.id),
					rows: grouped.chat.filter(matchesFilter),
					emptyText: t({ message: "No chat agents yet." }),
				},
				{
					id: "console",
					title: t({ message: "Console-only Agents" }),
					groupIds: grouped.console.map((c) => c.id),
					rows: grouped.console.filter(matchesFilter),
					emptyText: t({ message: "No console agents yet." }),
				},
			]
		: [
				{
					id: "all",
					title: t({ message: "Agents" }),
					groupIds: orderedIds,
					rows: configs.filter(matchesFilter),
					emptyText: t({ message: "No agents yet." }),
				},
			];
	const visibleSections =
		trimmed === "" ? sections : sections.filter((s) => s.rows.length > 0);
	const noMatches =
		trimmed !== "" && configs.length > 0 && visibleSections.length === 0;

	const moreActionsLabel = t({ message: "More agent actions" });

	const activeAgentId =
		isMarketplaceOpen || isCreatingCustomAgent ? null : selectedAgentId;

	return (
		<div className="w-64 shrink-0 border-r overflow-y-auto">
			<div className="p-3 space-y-3">
				<div className="relative flex-1 min-w-0">
					<HiMagnifyingGlass className="absolute left-2.5 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground pointer-events-none" />
					<input
						type="text"
						aria-label={t({ message: "Filter agents" })}
						placeholder={t({ message: "Filter agents..." })}
						value={filter}
						onChange={(e) => setFilter(e.target.value)}
						className="w-full h-8 pl-8 pr-2 text-sm bg-accent/50 rounded-md border-0 outline-none focus:bg-accent placeholder:text-muted-foreground"
					/>
				</div>

				{onOpenMarketplace ? (
					<button
						type="button"
						onClick={onOpenMarketplace}
						aria-current={isMarketplaceOpen ? true : undefined}
						className={settingsListItemClass(
							isMarketplaceOpen,
							"gap-2 w-full text-left",
						)}
					>
						<Store className="size-3.5 shrink-0" />
						<span className="flex-1">
							<Trans>Chat Agent Marketplace</Trans>
						</span>
					</button>
				) : null}

				{noMatches ? (
					<p className="px-2 text-sm text-muted-foreground">
						{t({ message: `No agents match "${trimmed}".` })}
					</p>
				) : visibleSections.length === 0 ? (
					<p className="px-2 text-sm text-muted-foreground">
						{t({ message: "No agents yet." })}
					</p>
				) : (
					visibleSections.map((section, index) => (
						<Fragment key={section.id}>
							{onOpenMarketplace || index > 0 ? <Separator /> : null}
							<SortableSection
								section={section}
								orderedIds={orderedIds}
								activeAgentId={activeAgentId}
								onSelectAgent={onSelectAgent}
								onReorder={onReorder}
							/>
						</Fragment>
					))
				)}

				<div className="flex items-center gap-1.5">
					<button
						type="button"
						disabled={isAdding}
						onClick={onCreateCustomAgent}
						aria-current={isCreatingCustomAgent ? true : undefined}
						className={settingsListItemClass(
							isCreatingCustomAgent,
							"gap-2 flex-1 min-w-0 text-left",
						)}
					>
						<Plus className="size-3.5 shrink-0" />
						<span className="flex-1">
							<Trans>Add custom console agent</Trans>
						</span>
					</button>
					<DropdownMenu>
						<DropdownMenuTrigger asChild>
							<button
								type="button"
								disabled={isAdding}
								aria-label={moreActionsLabel}
								title={moreActionsLabel}
								className={settingsListItemClass(
									false,
									"w-7 shrink-0 justify-center px-0",
								)}
							>
								<MoreHorizontal className="size-4" />
							</button>
						</DropdownMenuTrigger>
						<DropdownMenuContent align="start" className="w-56">
							{presets.length > 0 ? (
								<>
									<DropdownMenuLabel>
										<Trans>Add preset agent</Trans>
									</DropdownMenuLabel>
									{presets.map((preset) => (
										<DropdownMenuItem
											key={preset.presetId}
											onSelect={() => onAddAgent(preset)}
											className="gap-2"
										>
											<AgentIcon
												presetId={preset.presetId}
												className="size-4"
											/>
											{preset.label}
										</DropdownMenuItem>
									))}
									<DropdownMenuSeparator />
								</>
							) : null}
							<DropdownMenuItem
								onSelect={() => onResetToDefaults()}
								disabled={isResetting}
							>
								<Trans>Reset to defaults</Trans>
							</DropdownMenuItem>
						</DropdownMenuContent>
					</DropdownMenu>
				</div>
			</div>
		</div>
	);
}

interface SortableSectionProps {
	section: AgentSection;
	orderedIds: string[];
	activeAgentId: string | null;
	onSelectAgent: (id: string) => void;
	onReorder: (orderedIds: string[]) => void;
}

function SortableSection({
	section,
	orderedIds,
	activeAgentId,
	onSelectAgent,
	onReorder,
}: SortableSectionProps) {
	const sensors = useSensors(
		useSensor(MouseSensor, { activationConstraint: { distance: 4 } }),
		useSensor(TouchSensor, {
			activationConstraint: { delay: 150, tolerance: 5 },
		}),
		useSensor(KeyboardSensor),
	);
	const visibleIds = section.rows.map((row) => row.id);
	const keyboardDrag = useRef(false);
	const collisionDetection = useMemo(
		() => createSectionCollisionDetection(() => keyboardDrag.current),
		[],
	);

	const handleDragStart = (event: DragStartEvent) => {
		keyboardDrag.current = event.activatorEvent.type === "keydown";
	};

	const handleDragEnd = (event: DragEndEvent) => {
		const { active, over } = event;
		if (!over || active.id === over.id) return;
		const next = reorderWithinGroup(
			orderedIds,
			section.groupIds,
			visibleIds,
			String(active.id),
			String(over.id),
		);
		if (next) onReorder(next);
	};

	return (
		<DndContext
			id={`agents-settings-${section.id}`}
			sensors={sensors}
			collisionDetection={collisionDetection}
			onDragStart={handleDragStart}
			onDragEnd={handleDragEnd}
		>
			<SortableContext
				items={visibleIds}
				strategy={verticalListSortingStrategy}
			>
				<section aria-label={section.title}>
					<h2 className="text-xs font-semibold text-muted-foreground uppercase tracking-wide px-2 mb-2">
						{section.title}
					</h2>
					{section.rows.length > 0 ? (
						<nav aria-label={section.title} className="flex flex-col gap-0.5">
							{section.rows.map((row) => (
								<AgentSidebarRow
									key={row.id}
									row={row}
									isActive={row.id === activeAgentId}
									onSelect={() => onSelectAgent(row.id)}
								/>
							))}
						</nav>
					) : (
						<p className="px-2 text-sm text-muted-foreground">
							{section.emptyText}
						</p>
					)}
				</section>
			</SortableContext>
		</DndContext>
	);
}

interface AgentSidebarRowProps {
	row: HostAgentConfig;
	isActive: boolean;
	onSelect: () => void;
}

function AgentSidebarRow({ row, isActive, onSelect }: AgentSidebarRowProps) {
	const { t } = useLingui();
	const labelIdPrefix = useId().replace(/:/g, "");
	const nameId = `${labelIdPrefix}-agent-name`;
	const reorderActionId = `${labelIdPrefix}-reorder-action`;
	const cloudEnabled =
		useFeatureFlagEnabled(FEATURE_FLAGS.CLOUD_WORKSPACES) === true;
	const {
		setNodeRef,
		setActivatorNodeRef,
		attributes,
		listeners,
		isDragging,
		transform,
		transition,
	} = useSortable({ id: row.id });

	return (
		<div
			ref={setNodeRef}
			style={{
				transform: CSS.Translate.toString(transform),
				transition,
				opacity: isDragging ? 0.5 : undefined,
			}}
			className={cn("group/row relative", isDragging && "z-10")}
		>
			<button
				type="button"
				onClick={onSelect}
				aria-current={isActive ? true : undefined}
				className={settingsListItemClass(isActive, "gap-2 w-full text-left")}
			>
				<AgentIcon
					iconId={row.iconId}
					presetId={row.presetId}
					className="size-4"
				/>
				<span id={nameId} className="truncate flex-1">
					{row.label}
				</span>
				{cloudEnabled && isCloudAgentId(row.presetId) ? (
					<Cloud
						aria-label={t({ message: "Available in cloud workspaces" })}
						className="size-3.5 shrink-0 text-muted-foreground group-hover/row:opacity-0"
					/>
				) : null}
			</button>
			<button
				type="button"
				ref={setActivatorNodeRef}
				{...attributes}
				{...listeners}
				className={cn(
					"absolute right-1 top-1/2 -translate-y-1/2 p-0.5 rounded text-muted-foreground/60 hover:text-foreground hover:bg-accent cursor-grab active:cursor-grabbing",
					"opacity-0 group-hover/row:opacity-100 focus-visible:opacity-100 transition-opacity",
					isDragging && "opacity-100",
				)}
				aria-labelledby={`${reorderActionId} ${nameId}`}
			>
				<span id={reorderActionId} className="sr-only">
					<Trans>Drag to reorder</Trans>
				</span>
				<LuGripVertical aria-hidden="true" className="size-3.5" />
			</button>
		</div>
	);
}
