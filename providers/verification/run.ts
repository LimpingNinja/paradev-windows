import { writeFileSync } from "node:fs";
import { createContext, discoverRuntimes, PROVIDER_ID } from "./lib/context";
import { Checker, type Evidence, summarize } from "./lib/evidence";
import { trustAndGuardPhase } from "./lib/guardPhase";
import { hostPhase } from "./lib/hostPhase";
import { preflightAndInstall } from "./lib/storePhase";
import { workerPhase } from "./lib/workerPhase";

export async function runVerification(): Promise<Evidence> {
	const ctx = await createContext();
	const results: Evidence["checks"] = [];
	const collect = (checker: Checker) => results.push(...checker.results);
	try {
		const preflight = new Checker("preflight");
		const { missing, skipped } = await discoverRuntimes();
		for (const entry of missing) {
			await preflight.check(`runtime ${entry.label} exists`, () => {
				throw new Error(`runtime not found at ${entry.path}`);
			});
		}
		for (const reason of skipped) {
			preflight.skip("optional worker runtime", reason);
		}
		await preflight.check("artifact built and packed inside scratch", () =>
			Promise.resolve(
				`dist=${ctx.distCopy} pack=${ctx.packCopy} home=${ctx.home}`,
			),
		);
		collect(preflight);

		const store = new Checker("store");
		await preflightAndInstall(ctx, store);
		collect(store);

		const trustGuard = new Checker("trust-guard");
		await trustAndGuardPhase(ctx, trustGuard);
		collect(trustGuard);

		const worker = new Checker("worker");
		await workerPhase(ctx, worker);
		collect(worker);

		const host = new Checker("host");
		await hostPhase(ctx, host);
		collect(host);
	} catch (error) {
		const crashed = new Checker("run");
		await crashed.check("verification run completed without crashing", () => {
			throw error;
		});
		collect(crashed);
	}
	const evidence: Evidence = {
		generatedAt: new Date().toISOString(),
		home: ctx.home,
		scratch: ctx.scratch,
		runtimes: ctx.runtimes,
		artifact: { id: PROVIDER_ID, version: "1.0.0", digest: ctx.digest },
		checks: results,
		summary: summarize(results),
	};
	const evidencePath =
		process.env.PROVIDER_VERIFICATION_EVIDENCE?.trim() ||
		`${ctx.scratch}-evidence.json`;
	writeFileSync(evidencePath, `${JSON.stringify(evidence, null, "\t")}\n`);
	console.log(`evidence: ${evidencePath}`);
	console.log(
		`summary: pass=${evidence.summary.pass} fail=${evidence.summary.fail} ` +
			`expected-failure=${evidence.summary["expected-failure"]} skip=${evidence.summary.skip}`,
	);
	if (!process.env.PROVIDER_VERIFICATION_KEEP) ctx.cleanup();
	else console.log(`scratch kept: ${ctx.scratch}`);
	return evidence;
}

if (import.meta.main) {
	const evidence = await runVerification();
	if (evidence.summary.fail > 0) process.exit(1);
}
