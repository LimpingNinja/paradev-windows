import { IS_PROVIDER_TEST } from "shared/provider-test";
import { pinLegacyAppName } from "./legacy-app-name";

if (!IS_PROVIDER_TEST) pinLegacyAppName();
