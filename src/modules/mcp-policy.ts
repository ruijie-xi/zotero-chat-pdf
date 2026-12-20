import { getPref } from "../utils/prefs";
import { captureLibraryAccess, type LibraryAccess } from "./library-changes";

export type ClientGrant = {
  id: string; name: string; digest: string;
  access: "inherit" | LibraryAccess;
  allowUnverified: boolean;
  disabled: string[];
};

export interface ExternalAccess {
  principal: string;
  client?: ClientGrant;
  access: LibraryAccess;
  pinned: Set<string>;
  assertCurrent(): void;
}

export const optionalGroups = {
  history: ["search_chat_history", "read_chat_session", "list_item_chats"],
  source: ["list_plugin_source", "read_plugin_source", "search_plugin_source"],
  web: ["web_fetch", "web_search"],
  lookup: ["resolve_pdf_parent"],
  visuals: ["create_visual", "read_visual", "update_visual", "inspect_visual"],
  transcription: ["read_pdf_page"],
  refresh: ["refresh"],
};

export async function digestToken(token: string) {
  const hash = await Zotero.getMainWindow().crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return Array.from(new Uint8Array(hash), n => n.toString(16).padStart(2, "0")).join("");
}

export function grants(): ClientGrant[] {
  const list = JSON.parse(getPref("mcpClients") || "[]");
  if (!Array.isArray(list)) throw new Error("Invalid MCP client settings.");
  return list;
}

export async function authenticateClient(token: unknown): Promise<ClientGrant | undefined> {
  if (token === undefined) {
    if (getPref("mcpDefaultAccess") === "paired") throw new Error("Pair this MCP client in ChatPDF preferences.");
    return;
  }
  if (typeof token === "string" && /^[a-f0-9]{64}$/.test(token)) {
    const digest = await digestToken(token);
    const client = grants().find(entry => entry.digest === digest);
    if (client) return client;
  }
  throw new Error("Invalid or revoked ChatPDF client credential.");
}

export function clientAllows(client: ClientGrant | undefined, name: string) {
  return !client?.disabled.includes(name);
}

/** Unpaired agents can request review, but never inherit an automatic panel grant. */
export function externalAccess(win: Window, client: ClientGrant | undefined, sessionId: string, pinned: Set<string>): ExternalAccess {
  const defaults = getPref("mcpDefaultAccess") || "ask";
  const panel = client && client.access !== "inherit" ? client.access : captureLibraryAccess(win);
  const access: LibraryAccess = client
    ? client.access === "inherit" ? panel : client.access
    : { mode: defaults === "ask" && panel.mode !== "readonly" ? "ask" : "readonly", items: [], collections: [] };
  const stamp = JSON.stringify(client);
  return {
    principal: client?.id || sessionId, client, pinned, access,
    assertCurrent() {
      const valid = client
        ? JSON.stringify(grants().find(entry => entry.id === client.id)) === stamp
          && (client.access !== "inherit" || JSON.stringify(captureLibraryAccess(win)) === JSON.stringify(panel))
        : (getPref("mcpDefaultAccess") || "ask") === defaults && defaults !== "paired"
          && (access.mode === "readonly" || getPref("agentLibraryEditMode") !== "readonly");
      if (!valid) throw new Error("MCP access changed or was revoked. Request a new preview.");
    },
  };
}
