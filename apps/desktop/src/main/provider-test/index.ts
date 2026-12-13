import { createRequire } from "node:module";
import { app } from "electron";
import { startProviderTest } from "./provider-test";

// A static import pulls in shared chunks that resolve the app home before this entry runs.
startProviderTest(app, process.env, () =>
	createRequire(__filename)("./index.js"),
);
