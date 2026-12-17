import { afterEach, expect, test } from "bun:test";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { LinkedParentBreadcrumb } from "./LinkedParentBreadcrumb";

afterEach(cleanup);

test("shows parent then child and goes back on click", () => {
	let backs = 0;
	const view = render(
		<LinkedParentBreadcrumb
			childTitle="Billing review"
			onBack={() => {
				backs += 1;
			}}
			parentTitle="Billing parent"
		/>,
	);
	const nav = view.getByRole("navigation", { name: "Breadcrumb" });
	expect(nav.textContent).toContain("Billing parent");
	expect(nav.textContent).toContain("Billing review");
	expect(view.getByText("Billing review").getAttribute("aria-current")).toBe(
		"page",
	);
	fireEvent.click(view.getByRole("button", { name: /Billing parent/ }));
	expect(backs).toBe(1);
});

test("falls back to plain names before titles arrive", () => {
	const view = render(
		<LinkedParentBreadcrumb childTitle="" onBack={() => {}} parentTitle="" />,
	);
	expect(view.container.textContent).toContain("Parent chat");
	expect(view.container.textContent).toContain("Subagent chat");
});
