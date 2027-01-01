import { local as localStorage } from "./storage.ts";
const key = "airf-paper-theme";
type Theme = "light" | "dark";

function apply(theme: Theme) {
  document.documentElement.dataset.theme = theme;
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", theme === "dark" ? "#161a18" : "#f8f6f1");
  for (const button of document.querySelectorAll<HTMLElement>("[data-set-theme]")) {
    button.setAttribute("aria-pressed", String(button.dataset.setTheme === theme));
  }
}

export function themeSwitch() {
  const theme = document.documentElement.dataset.theme;
  return `<div class="theme-switch" role="group" aria-label="Тема оформления">
    <button type="button" data-set-theme="light" aria-pressed="${theme === "light"}">Бумага</button>
    <button type="button" data-set-theme="dark" aria-pressed="${theme === "dark"}">Вечер</button></div>`;
}

apply(localStorage.getItem(key) === "dark" ? "dark" : "light");
document.addEventListener("click", event => {
  const theme = event.target instanceof Element && event.target.closest<HTMLElement>("[data-set-theme]")?.dataset.setTheme;
  if (theme !== "light" && theme !== "dark") return;
  localStorage.setItem(key, theme);
  apply(theme);
});
window.addEventListener("storage", event => {
  if (event.key === key) apply(event.newValue === "dark" ? "dark" : "light");
});
