export function selectPane(root: HTMLElement | null, desk: { lessonPane: "log" | "board" },
  pane: "log" | "board", focusInput = false) {
  desk.lessonPane = pane;
  const workspace = root?.querySelector<HTMLElement>(".workspace");
  if (workspace) workspace.dataset.pane = pane;
  root?.querySelectorAll<HTMLButtonElement>("button[data-pane]").forEach(button =>
    button.setAttribute("aria-pressed", String(button.dataset.pane === pane)));
  if (focusInput) root?.querySelector<HTMLInputElement>("#draft")?.focus();
}
