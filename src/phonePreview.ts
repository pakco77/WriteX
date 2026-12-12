/**
 * The frame belongs to the preview, not the article. Callers render into the
 * returned viewport and keep their scroll and selection logic on that node.
 */
export function createPhonePreview(stage: HTMLElement, contentClass: string, label: string): HTMLDivElement {
  stage.addClass("wx-phone-fit");
  const frame = stage.createDiv({ cls: "wx-phone" });
  const screen = frame.createDiv({ cls: "wx-phone-screen" });
  const status = screen.createDiv({ cls: "wx-phone-status", attr: { "aria-hidden": "true" } });
  status.createSpan({ cls: "wx-phone-clock", text: "9:41" });
  status.createSpan({ cls: "wx-phone-island" });
  const icons = status.createSpan({ cls: "wx-phone-icons" });
  icons.createSpan({ cls: "wx-phone-signal" });
  icons.createSpan({ cls: "wx-phone-wifi" });
  icons.createSpan({ cls: "wx-phone-battery" });

  const viewport = screen.createDiv({
    cls: "wx-phone-content " + contentClass,
    attr: label ? { role: "region", "aria-label": label } : { "aria-hidden": "true" },
  });
  screen.createDiv({ cls: "wx-phone-home", attr: { "aria-hidden": "true" } });
  return viewport;
}
