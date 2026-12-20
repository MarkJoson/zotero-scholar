(function (S) {
  "use strict";

  S.confirmHostCommand = function (win, info, signal) {
    return new Promise((resolve) => {
      if (signal && signal.aborted) {
        resolve(false);
        return;
      }

      let settled = false;
      let cleaned = false;
      let dialog = null;
      let cancelButton = null;
      let allowButton = null;

      const onAbort = () => settle(false);
      const onUnload = () => settle(false);
      const onCancelEvent = (event) => {
        event.preventDefault();
        settle(false);
      };
      const onClose = () => settle(false);
      const onKeyDown = (event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          settle(false);
        }
      };
      const onCancelClick = (event) => {
        event.preventDefault();
        settle(false);
      };
      const onAllowClick = (event) => {
        event.preventDefault();
        if (settled) return;
        settle(true);
      };

      function cleanup() {
        if (cleaned) return;
        cleaned = true;
        if (signal && typeof signal.removeEventListener === "function") {
          signal.removeEventListener("abort", onAbort);
        }
        win.removeEventListener("unload", onUnload);
        win.removeEventListener("pagehide", onUnload);
        if (dialog) {
          dialog.removeEventListener("cancel", onCancelEvent);
          dialog.removeEventListener("close", onClose);
          dialog.removeEventListener("keydown", onKeyDown);
          if (cancelButton) cancelButton.removeEventListener("click", onCancelClick);
          if (allowButton) allowButton.removeEventListener("click", onAllowClick);
          try {
            if (dialog.open && typeof dialog.close === "function") dialog.close();
          } catch (_) {}
          dialog.remove();
        }
      }

      function settle(value) {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(value);
      }

      try {
        const doc = win.document;
        const el = (...args) => S.el(doc, ...args);
        const { directory = "", command = "", reason = "" } = info || {};

        const d = el(
          "dialog",
          "",
          "box-sizing:border-box;color-scheme:light dark;color:CanvasText;background:Canvas;border:1px solid #8886;border-radius:14px;box-shadow:0 20px 60px #0003;padding:16px 18px;width:min(620px,90vw);max-height:86vh;overflow:auto;font:13px/1.5 system-ui,sans-serif"
        );
        dialog = d;
        d.className = "scholar-host-approval";
        d.setAttribute("aria-modal", "true");
        d.setAttribute("aria-labelledby", "scholar-host-approval-title");
        d.setAttribute("aria-describedby", "scholar-host-approval-risk");

        const title = el("h2", "允许在本机运行这条命令？", "margin:0 0 8px;font-size:17px;line-height:1.35");
        title.id = "scholar-host-approval-title";

        const risk = el(
          "p",
          "命令以你的身份在沙箱外运行，可以读写本机文件和访问网络。输出会发给模型。授权仅对本次生效。",
          "margin:0 0 10px;padding:8px 10px;border:1px solid #d9770680;border-radius:8px;background:#d9770618;color:inherit;white-space:pre-wrap;overflow-wrap:anywhere"
        );
        risk.id = "scholar-host-approval-risk";

        const field = (label, value) => {
          const wrap = el("div", "", "margin:8px 0 0");
          const lab = el("div", label, "font-weight:600;margin:0 0 3px");
          const box = el(
            "pre",
            value == null ? "" : String(value),
            "margin:0;padding:7px 9px;border:1px solid #8885;border-radius:8px;background:#8881;color:inherit;white-space:pre-wrap;overflow-wrap:anywhere;word-break:break-word;user-select:text;-webkit-user-select:text;overflow:auto;max-height:150px;font:12px/1.45 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;tab-size:4"
          );
          box.setAttribute("aria-label", label);
          box.tabIndex = 0;
          wrap.append(lab, box);
          return wrap;
        };

        const bar = el("div", "", "display:flex;justify-content:flex-end;gap:8px;margin-top:14px;flex-wrap:wrap");
        const buttonCss = "appearance:none;border:1px solid #8886;border-radius:7px;padding:6px 12px;cursor:pointer;font:inherit;color:inherit;background:#8881;white-space:nowrap";
        const cancel = el("button", "取消", buttonCss);
        const allow = el(
          "button",
          "允许执行此命令",
          buttonCss + ";background:#b42318;border-color:#b42318;color:#fff;font-weight:600"
        );
        cancelButton = cancel;
        allowButton = allow;
        for (const btn of [cancel, allow]) btn.setAttribute("type", "button");
        cancel.setAttribute("autofocus", "");
        bar.append(cancel, allow);

        d.append(
          title,
          risk,
          field("目录", directory),
          field("命令", command),
          field("原因", reason),
          bar
        );

        d.addEventListener("cancel", onCancelEvent);
        d.addEventListener("close", onClose);
        d.addEventListener("keydown", onKeyDown);
        cancel.addEventListener("click", onCancelClick);
        allow.addEventListener("click", onAllowClick);
        if (signal && typeof signal.addEventListener === "function") {
          signal.addEventListener("abort", onAbort, { once: true });
        }
        win.addEventListener("unload", onUnload, { once: true });
        win.addEventListener("pagehide", onUnload, { once: true });

        if ((signal && signal.aborted) || settled) {
          settle(false);
          return;
        }

        doc.documentElement.append(d);
        if (typeof d.showModal === "function") d.showModal();
        else d.setAttribute("open", "");

        if (settled) return;
        try {
          cancel.focus({ preventScroll: true });
        } catch (_) {
          try { cancel.focus(); } catch (_) {}
        }
      } catch (_) {
        settle(false);
      }
    });
  };
})(Scholar);
