import type { AlertButton } from "react-native";

// React Native Web's Alert is a no-op. A modal dialog keeps focus and Escape
// handling in the browser, including when a confirmation opens inside a sheet.
function alert(title: string, message?: string, buttons?: AlertButton[]) {
  const actions = buttons?.length ? buttons : [{ text: "OK" }];
  const dialog = document.createElement("dialog");
  const id = "guard-alert-" + (++sequence);
  dialog.className = "guard-alert";
  dialog.setAttribute("role", "alertdialog");
  dialog.setAttribute("aria-labelledby", id);
  const style = document.createElement("style");
  style.textContent = `
    .guard-alert { box-sizing:border-box; margin:auto; width:min(392px,calc(100% - 32px));
      max-height:calc(100dvh - 32px); overflow:auto; padding:24px; border:1px solid #e4e6ea;
      border-radius:20px; background:white; color:#17181a; box-shadow:0 16px 68px #10172033;
      font:15px/1.45 system-ui,sans-serif; text-align:left; overflow-wrap:anywhere; }
    .guard-alert::backdrop { background:#11182755; }
    .guard-alert h2 { font:650 21px/1.2 system-ui,sans-serif; letter-spacing:-.03em; margin:0; }
    .guard-alert p { margin:10px 0 0; color:#52565d; white-space:pre-wrap; }
    .guard-alert footer { display:flex; justify-content:flex-end; gap:10px; flex-wrap:wrap; margin-top:24px; }
    .guard-alert button { padding:10px 16px; border:1px solid transparent; border-radius:11px;
      min-width:64px; min-height:44px; font:600 14px system-ui,sans-serif; cursor:pointer; background:#17181a; color:white; }
    .guard-alert button.cancel { background:#fff; border-color:#d1d5db; color:#17181a; }
    .guard-alert button.destructive { background:#b42318; }
    .guard-alert button:focus-visible { outline:3px solid #2861c2; outline-offset:2px; }
  `;
  const heading = document.createElement("h2");
  heading.id = id;
  heading.textContent = title;
  dialog.append(style, heading);
  if (message) {
    const description = document.createElement("p");
    description.textContent = message;
    description.id = id + "-description";
    dialog.setAttribute("aria-describedby", description.id);
    dialog.append(description);
  }
  const footer = document.createElement("footer");
  const cancel = actions.find(action => action.style === "cancel");
  const dismiss = () => dialog.close();
  dialog.addEventListener("close", () => {
    window.removeEventListener("popstate", dismiss);
    dialog.remove();
  }, { once: true });
  for (const action of actions) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = action.text || "OK";
    button.className = action.style ?? "default";
    button.autofocus = action === (cancel ?? actions[0]);
    button.onclick = () => {
      if (!dialog.open) return;
      dismiss();
      action.onPress?.();
    };
    footer.append(button);
  }
  dialog.append(footer);
  const host = document.activeElement?.closest('[aria-modal="true"],[role="dialog"]') ?? document.body;
  host.append(dialog);
  window.addEventListener("popstate", dismiss);
  dialog.showModal();
}
let sequence = 0;
export const Alert = { alert };
