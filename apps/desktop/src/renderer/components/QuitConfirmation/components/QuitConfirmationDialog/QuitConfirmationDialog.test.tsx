import { afterEach, describe, expect, mock, test } from "bun:test";

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const { cleanup, fireEvent, render, screen } = await import(
	"@testing-library/react"
);
const { QuitConfirmationDialog } = await import("./QuitConfirmationDialog");

afterEach(() => {
	cleanup();
});

function renderDialog(open = true) {
	const onConfirm = mock(() => {});
	const onCancel = mock(() => {});
	render(
		<QuitConfirmationDialog
			open={open}
			displayName="Paradev"
			onConfirm={onConfirm}
			onCancel={onCancel}
		/>,
	);
	return { onConfirm, onCancel };
}

describe("QuitConfirmationDialog", () => {
	test("shows the quit copy and both choices", () => {
		renderDialog();
		expect(screen.getByText("Quit Paradev")).toBeTruthy();
		expect(screen.getByText("Are you sure you want to quit?")).toBeTruthy();
		expect(screen.getByRole("button", { name: "Quit" })).toBeTruthy();
		expect(screen.getByRole("button", { name: "Cancel" })).toBeTruthy();
	});

	test("confirms from the Quit button", () => {
		const { onConfirm, onCancel } = renderDialog();
		fireEvent.click(screen.getByRole("button", { name: "Quit" }));
		expect(onConfirm).toHaveBeenCalledTimes(1);
		expect(onCancel).not.toHaveBeenCalled();
	});

	test("cancels from the Cancel button", () => {
		const { onConfirm, onCancel } = renderDialog();
		fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
		expect(onCancel).toHaveBeenCalledTimes(1);
		expect(onConfirm).not.toHaveBeenCalled();
	});

	test("cancels on Escape", () => {
		const { onConfirm, onCancel } = renderDialog();
		fireEvent.keyDown(document, { key: "Escape" });
		expect(onCancel).toHaveBeenCalledTimes(1);
		expect(onConfirm).not.toHaveBeenCalled();
	});

	test("renders nothing while closed", () => {
		renderDialog(false);
		expect(screen.queryByText("Are you sure you want to quit?")).toBeNull();
	});

	test("keeps background hotkeys from firing while open", () => {
		renderDialog();
		const background = mock((_event: KeyboardEvent) => {});
		document.addEventListener("keydown", background);
		try {
			const quit = screen.getByRole("button", { name: "Quit" });
			fireEvent.keyDown(quit, { key: "z", ctrlKey: true });
			fireEvent.keyDown(quit, { key: "a" });
			fireEvent.keyDown(quit, { key: "Tab", ctrlKey: true });
			fireEvent.keyDown(quit, { key: "Tab", ctrlKey: true, shiftKey: true });
			fireEvent.keyDown(quit, {
				key: "ArrowDown",
				ctrlKey: true,
				shiftKey: true,
				altKey: true,
			});
			fireEvent.keyDown(quit, { key: "Enter", metaKey: true });
			expect(background).not.toHaveBeenCalled();
		} finally {
			document.removeEventListener("keydown", background);
		}
	});

	test("lets dialog keys through while open", () => {
		renderDialog();
		const background = mock((_event: KeyboardEvent) => {});
		document.addEventListener("keydown", background);
		try {
			const quit = screen.getByRole("button", { name: "Quit" });
			fireEvent.keyDown(quit, { key: "Enter" });
			fireEvent.keyDown(quit, { key: "Tab", shiftKey: true });
			fireEvent.keyDown(quit, { key: "ArrowDown" });
			expect(background).toHaveBeenCalledTimes(3);
		} finally {
			document.removeEventListener("keydown", background);
		}
	});

	test("background hotkeys work again once closed", () => {
		const view = render(
			<QuitConfirmationDialog
				open
				displayName="Paradev"
				onConfirm={() => {}}
				onCancel={() => {}}
			/>,
		);
		view.rerender(
			<QuitConfirmationDialog
				open={false}
				displayName="Paradev"
				onConfirm={() => {}}
				onCancel={() => {}}
			/>,
		);
		const background = mock((_event: KeyboardEvent) => {});
		document.addEventListener("keydown", background);
		try {
			fireEvent.keyDown(document, { key: "z", ctrlKey: true });
			expect(background).toHaveBeenCalledTimes(1);
		} finally {
			document.removeEventListener("keydown", background);
		}
	});
});
