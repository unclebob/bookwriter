// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import type { Header } from "../internals/model";
import { reflectHeader } from "./headerPaint";

const header: Header = {
  id: 'say"hi',
  title: "Inward still",
  synopsis: "Next: one",
  status: "done",
  role: "front",
  unit: "chapter",
};

describe("header paint", () => {
  it("shows the new title and synopsis in the outline and the header form", () => {
    document.body.innerHTML = `
      <input id="field-title" value="Inward" />
      <textarea id="field-synopsis">Old</textarea>
      <select id="field-status"><option>idea</option><option>done</option></select>
      <select id="field-role"><option>body</option><option>front</option></select>
      <input type="radio" name="unit" value="text" checked />
      <input type="radio" name="unit" value="chapter" />
      <div data-id="book"><span class="title">Book</span></div>
      <div data-id='say"hi'><span class="title">Inward</span><span class="synopsis">Old</span></div>
    `;
    reflectHeader(document, header, "chapter", "Inward still");
    expect(value("#field-title")).toBe("Inward still");
    expect(value("#field-synopsis")).toBe("Next: one");
    expect(value("#field-status")).toBe("done");
    expect(value("#field-role")).toBe("front");
    expect(checked("chapter")).toBe(true);
    expect(checked("text")).toBe(false);
    const row = [...document.querySelectorAll<HTMLElement>("[data-id]")].find((item) => item.dataset.id === header.id);
    expect(row?.querySelector(".title")?.textContent).toBe("Inward still");
    expect(row?.querySelector(".synopsis")?.textContent).toBe("Next: one");
    expect(document.querySelector("[data-id=book] .title")?.textContent).toBe("Book");
  });

  it("leaves a document that has no header form", () => {
    document.body.innerHTML = "<div></div>";
    expect(() => reflectHeader(document, header, "text", "Inward still")).not.toThrow();
  });
});

function value(selector: string): string {
  const field = document.querySelector<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(selector);
  return field?.value ?? "";
}

function checked(unit: string): boolean {
  const input = document.querySelector<HTMLInputElement>(`input[value="${unit}"]`);
  return input?.checked === true;
}
