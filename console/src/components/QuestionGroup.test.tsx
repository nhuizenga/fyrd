import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { question } from "../test/fixtures";
import QuestionGroup from "./QuestionGroup";

vi.mock("../api");

describe("QuestionGroup option descriptions", () => {
  it("shows a single-select option's description under its button, as plain text", () => {
    const { container } = render(
      <QuestionGroup
        group={[question({ options: ["Apple", "Banana"], descriptions: ["Crisp <b>red</b>", null] })]}
        onChanged={() => {}}
      />,
    );
    expect(screen.getByRole("button", { name: "Apple" })).toBeInTheDocument();
    expect(screen.getByText("Crisp <b>red</b>")).toBeInTheDocument();
    expect(container.querySelector("b")).toBeNull();
    expect(screen.queryByText("null")).toBeNull();
  });

  it("shows a multi-select option's description", () => {
    render(<QuestionGroup group={[question({ multiSelect: true, options: ["A", "B"], descriptions: ["About A", null] })]} onChanged={() => {}} />);
    expect(screen.getByText("About A")).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: /A/ })).toBeInTheDocument();
  });

  it("renders no description text when the server sends none", () => {
    const { container } = render(<QuestionGroup group={[question({ options: ["Apple", "Banana"] })]} onChanged={() => {}} />);
    expect(container.querySelector(".question-option")).toBeNull();
    expect(container.querySelector(".question-options")?.textContent).toBe("AppleBanana");
  });
});
