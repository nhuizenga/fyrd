import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { vi } from "vitest";
import Composer from "./Composer";

beforeEach(() => localStorage.clear());

const renderComposer = (props: Partial<React.ComponentProps<typeof Composer>> = {}) => {
  const onSend = vi.fn().mockResolvedValue(true);
  render(<Composer sessionId="a" sending={false} blocked={null} height={80} onSend={onSend} allowAttachments={false} {...props} />);
  return onSend;
};

describe("Composer actions", () => {
  it("shows the extra actions immediately left of Send", () => {
    renderComposer({ actions: <button>Dismiss</button> });
    const dismiss = screen.getByRole("button", { name: "Dismiss" });
    const send = screen.getByRole("button", { name: "Send" });
    expect(dismiss.nextElementSibling).toBe(send);
  });

  it("keeps Send disabled for an empty box by default", () => {
    renderComposer();
    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
  });

  it("sends an empty message when canSendEmpty is set", async () => {
    const onSend = renderComposer({ canSendEmpty: true });
    const send = screen.getByRole("button", { name: "Send" });
    expect(send).toBeEnabled();
    await userEvent.click(send);
    expect(onSend).toHaveBeenCalledWith("", [], []);
  });

  it("canSendEmpty still respects sending and blocked", () => {
    renderComposer({ canSendEmpty: true, blocked: "over budget" });
    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
  });
});
