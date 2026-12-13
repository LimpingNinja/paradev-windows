import { manageCommand } from "../shared";

export default manageCommand(
	"remove",
	"Remove a provider from this machine. With --digest for a staged version, only that version goes. Versions held by running chats are kept until they end",
	"optional",
);
