import { manageCommand } from "../shared";

export default manageCommand(
	"disable",
	"Stop new chats from starting with this provider, without removing it or stopping running chats",
	"active",
);
