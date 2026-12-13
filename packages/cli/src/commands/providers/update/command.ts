import { manageCommand } from "../shared";

export default manageCommand(
	"update",
	"Activate a newer staged version. Running chats keep the version they started with",
	"required",
);
