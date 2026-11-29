import { icon, type IconName } from "./icons.ts";

export function byId<T extends HTMLElement = HTMLElement>(id: string): T {
  return document.getElementById(id) as T;
}
export function element<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string, className?: string) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}
export function button(text: string, click: () => void, className?: string, glyph?: IconName) {
  const node = element("button", undefined, className);
  node.type = "button";
  if (glyph) node.append(icon(glyph));
  node.append(element("span", text));
  node.onclick = click;
  return node;
}
export function row(...children: HTMLElement[]) {
  const node = element("div", undefined, "row");
  node.append(...children);
  return node;
}
export function field(name: string, input: HTMLElement) {
  const label = element("label", undefined, "field");
  label.append(element("span", name, "field-label"), input);
  return label;
}
export function fields(...children: HTMLElement[]) {
  const box = element("div", undefined, "fields");
  box.append(...children);
  return box;
}
export function group(name: string, ...children: HTMLElement[]) {
  const node = element("section", undefined, "card");
  node.append(element("h3", name, "card-title"), ...children);
  return node;
}
export function cleanValue(value: number, decimals?: number): string {
  if (!Number.isFinite(value)) return "";
  if (decimals === undefined) return value.toString();
  const rounded = Number(value.toFixed(decimals));
  return Object.is(rounded, -0) ? "0" : rounded.toString();
}
export function numberInput(value: number, label: string, step = "any", decimals?: number) {
  const input = element("input");
  input.type = "number";
  input.step = step;
  input.value = cleanValue(value, decimals);
  input.setAttribute("aria-label", label);
  return input;
}
export function numeric(input: HTMLInputElement) {
  if (!Number.isFinite(input.valueAsNumber)) throw new Error("Enter a finite number for " + input.getAttribute("aria-label") + ".");
  return input.valueAsNumber;
}
export function slider(min: number, max: number, step: number, value: number, label: string) {
  const input = element("input", undefined, "slider");
  input.type = "range";
  input.min = String(min);
  input.max = String(max);
  input.step = String(step);
  input.value = String(Math.max(min, Math.min(max, value)));
  input.setAttribute("aria-label", label);
  return input;
}
export function choice<T extends string>(options: { value: T; text: string }[], value: T, name: string) {
  const select = element("select");
  for (const item of options) {
    const option = element("option", item.text);
    option.value = item.value;
    select.append(option);
  }
  select.value = value;
  select.setAttribute("aria-label", name);
  return select;
}
export function toggle(name: string, checked: boolean, change: (enabled: boolean) => void) {
  const wrapper = element("label", undefined, "toggle");
  const input = element("input");
  input.type = "checkbox";
  input.checked = checked;
  input.onchange = () => change(input.checked);
  wrapper.append(input, element("span", name));
  return wrapper;
}
export function table(headings: string[]) {
  const table = element("table");
  const header = table.createTHead().insertRow();
  for (const text of headings) header.append(element("th", text));
  return { table, body: table.createTBody() };
}
export function ampText(value: number): string {
  if (!Number.isFinite(value)) return "—";
  const abs = Math.abs(value);
  const sign = value < 0 ? "−" : "";
  for (const [factor, suffix] of [[1e12, "T"], [1e9, "G"], [1e6, "M"], [1e3, "k"]] as const) {
    if (abs >= factor) return sign + Number((abs / factor).toPrecision(3)) + suffix;
  }
  if (abs === 0) return "0";
  if (abs < 0.001) return sign + abs.toExponential(1);
  return sign + Number(abs.toPrecision(4)).toString();
}
