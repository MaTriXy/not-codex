import { makeSideChatAttempts } from "@notcodex/shared/sideChat";
import { randomUUID } from "./utils";

export { parseSideChatCommand, quoteSideChatReply } from "@notcodex/shared/sideChat";
export const sideChatAttempt = makeSideChatAttempts(randomUUID, () => window.sessionStorage);
