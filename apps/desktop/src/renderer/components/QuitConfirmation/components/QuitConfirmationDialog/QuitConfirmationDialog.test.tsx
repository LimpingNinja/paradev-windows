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
});
