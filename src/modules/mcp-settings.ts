import { h } from "../utils/dom";
import { uiText } from "../utils/ui-text";
import { setPref } from "../utils/prefs";
import { grants, digestToken, optionalGroups, type ClientGrant } from "./mcp-policy";
import { captureLibraryAccess, type LibraryEditMode } from "./library-changes";

const modes = {
  readonly: ["Read only", "只读"], ask: ["Review each batch", "每批审阅"],
  inherit: ["Follow the panel", "跟随面板"], library: ["Fix current library", "固定当前文献库"],
  collection: ["Fix current collection tree", "固定当前集合及子集合"], selected: ["Fix selected items", "固定选中条目"],
} as const;

export function initMcpSettings(root: HTMLElement | null) {
  if (!root || root.dataset.initialized) return;
  root.dataset.initialized = "true";
  const doc = root.ownerDocument!;
  const list = h(doc, "div"), message = h(doc, "p", { role: "status" });
  const name = h(doc, "input", { placeholder: uiText("Client label", "客户端名称"), maxlength: "60" }) as HTMLInputElement;
  const radio = h(doc, "div"), options = h(doc, "div");
  const choices = Object.entries(modes).map(([value, label]) => {
    const input = h(doc, "input", { type: "radio", name: "chatpdf-mcp-scope", value }) as HTMLInputElement;
    radio.append(h(doc, "label", {}, input, uiText(label[0], label[1])), " ");
    input.checked = value === "ask";
    return input;
  });
  function check(en: string, zh: string, checked = false) {
    const input = h(doc, "input", { type: "checkbox" }) as HTMLInputElement;
    input.checked = checked;
    options.append(h(doc, "label", {}, input, uiText(en, zh)), " ");
    return input;
  }
  const controls = [
    [optionalGroups.history, check("Chat history", "聊天记录")], [optionalGroups.source, check("Plugin source", "插件源码")],
    [optionalGroups.web, check("Web", "网页")], [optionalGroups.visuals, check("Drawing", "绘图", true)],
    [optionalGroups.lookup, check("PDF parent lookup (may contact publishers)", "查找 PDF 父条目（可能访问出版商）", true)],
    [optionalGroups.transcription, check("Markdown (may incur charges)", "转录（可能计费）")],
    [optionalGroups.refresh, check("Force retranscription", "强制重新转录", false)],
  ] as const;
  const allow = check("Allow unverified title with a unique confirmed identifier", "唯一标识匹配时允许标题未核实", false);
  const button = (en: string, zh: string) => h(doc, "button", { type: "button" }, uiText(en, zh)) as HTMLButtonElement;
  const create = button("Pair client", "配对客户端");
  let editing: string | undefined;
  const reset = button("New client", "新客户端");
  reset.hidden = true;
  reset.onclick = () => {
    editing = undefined;
    name.value = "";
    create.textContent = uiText("Pair client", "配对客户端");
    reset.hidden = true;
    choices.forEach(input => { input.checked = input.value === "ask"; });
    allow.checked = false;
    for (const [group, control] of controls) control.checked = group === optionalGroups.visuals || group === optionalGroups.lookup;
    hide.click();
  };
  const output = h(doc, "input", { readonly: "readonly", "aria-label": "ZOTERO_MCP_TOKEN", style: "width:100%" }) as HTMLInputElement;
  output.hidden = true;
  const hide = button("Clear credential display", "清除凭据显示");
  hide.hidden = true;
  hide.onclick = () => { output.value = ""; output.hidden = hide.hidden = true; message.textContent = ""; };
  const save = (items: ClientGrant[]) => { setPref("mcpClients", JSON.stringify(items)); render(); };
  function render() {
    list.replaceChildren();
    for (const entry of grants()) {
      const access = entry.access;
      const label = modes[access === "inherit" ? "inherit" : access.mode];
      const details = access === "inherit" ? "" : [access.libraryID, ...access.collections, ...access.items].filter(Boolean).join(" ");
      const revoke = button("Revoke", "撤销授权");
      revoke.onclick = () => { reset.click(); save(grants().filter(g => g.id !== entry.id)); };
      const edit = button("Edit access", "修改权限");
      edit.onclick = () => {
        hide.click();
        editing = entry.id;
        name.value = entry.name;
        choices.forEach(input => { input.checked = input.value === (access === "inherit" ? access : access.mode); });
        allow.checked = entry.allowUnverified;
        for (const [group, control] of controls) control.checked = !group.some(value => entry.disabled.includes(value));
        reset.hidden = false;
        create.textContent = uiText("Save with current selection", "按当前选择保存");
        message.textContent = uiText("Fixed scopes will be recaptured from the main window.", "保存会按主窗口当前选择重新固定授权范围。");
        name.focus();
      };
      const pause = button("Make read-only", "改为只读");
      pause.onclick = () => {
        reset.click();
        save(grants().map(g => g.id !== entry.id ? g : { ...g, access: { mode: "readonly", items: [], collections: [] }, allowUnverified: false }));
      };
      const row = h(doc, "p", {}, entry.name + " · " + uiText(label[0], label[1]) + " " + details + " ", edit, pause, revoke);
      if (entry.allowUnverified) row.append(" ", uiText("Unverified title allowed", "允许标题未核实"));
      if (entry.disabled.length) row.append(h(doc, "small", {}, uiText(" Disabled ", " 已禁用 ") + entry.disabled.join(", ")));
      list.append(row);
    }
  }
  create.onclick = async event => {
    if (!event.isTrusted || create.disabled) return;
    create.disabled = true;
    try {
      hide.click();
      const label = name.value.trim();
      if (!label || grants().some(g => g.name === label && g.id !== editing)) throw new Error(uiText("Use a new client label.", "请输入未使用的客户端名称。"));
      const mode = choices.find(input => input.checked)!.value as LibraryEditMode | "inherit";
      const win = Zotero.getMainWindow();
      const access = mode === "inherit" ? mode : captureLibraryAccess(win, mode);
      if (access !== "inherit" && ((mode === "selected" && !access.items.length) ||
          (mode === "collection" && !access.collections.length) || (mode === "library" && !access.libraryID))) {
        throw new Error(uiText("Select the target in Zotero first.", "请先在 Zotero 主窗口选择目标。"));
      }
      const settings = { name: label, access, allowUnverified: allow.checked,
        disabled: controls.flatMap(([names, input]) => input.checked ? [] : names) } satisfies Partial<ClientGrant>;
      if (editing) {
        save(grants().map(g => g.id !== editing ? g : { ...g, ...settings }));
        reset.click();
        message.textContent = uiText("Access updated. Reconnect the client.", "权限已更新，请重新连接。");
        return;
      }
      const bytes = new Uint8Array(32);
      win.crypto.getRandomValues(bytes);
      const token = Array.from(bytes, n => n.toString(16).padStart(2, "0")).join("");
      const digest = await digestToken(token);
      save([...grants(), { id: win.crypto.randomUUID(), digest, ...settings }]);
      reset.click();
      output.value = token;
      output.hidden = hide.hidden = false;
      message.textContent = uiText("Shown once. Set ZOTERO_MCP_TOKEN in this server's environment and reconnect.", "仅显示一次。请将凭据设置为此服务的环境变量 ZOTERO_MCP_TOKEN 并重连。");
      output.select();
    } catch (error) { message.textContent = String(error); }
    finally { create.disabled = false; }
  };
  root.append(list, name, radio, options, create, reset, message, output, hide);
  render();
}
