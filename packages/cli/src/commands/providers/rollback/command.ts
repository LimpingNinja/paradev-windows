import { manageCommand } from "../shared";

export default manageCommand(
	"rollback",
	"Roll back to the staged version named by --digest, or to the previous version without it. Rolling back to the version already active changes nothing. Revoked versions stay blocked",
	"optional",
);
