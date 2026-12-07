import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { NumberSetting } from "./NumberSetting";

afterEach(cleanup);

function mount(onCommit = vi.fn(async () => true), value = 160) {
  const view = render(
    <NumberSetting label="Panel animation" value={value} min={0} max={400} onCommit={onCommit} />,
  );
  const field = screen.getByLabelText<HTMLInputElement>("Panel animation");
  return { ...view, field, onCommit };
}

describe("NumberSetting", () => {
  it("commits the typed value on Enter", async () => {
    const { field, onCommit } = mount();
    fireEvent.change(field, { target: { value: "90" } });
    expect(onCommit).not.toHaveBeenCalled();
    const notCancelled = fireEvent.keyDown(field, { key: "Enter" });
    expect(notCancelled).toBe(false);
    await waitFor(() => expect(onCommit).toHaveBeenCalledWith(90));
    expect(onCommit).toHaveBeenCalledTimes(1);
  });

  it("commits on blur as well", async () => {
    const { field, onCommit } = mount();
    fireEvent.change(field, { target: { value: "120" } });
    fireEvent.blur(field);
    await waitFor(() => expect(onCommit).toHaveBeenCalledWith(120));
  });

  it("reverts the draft to the saved value when the commit resolves false", async () => {
    const onCommit = vi.fn(async () => false);
    const { field } = mount(onCommit);
    fireEvent.change(field, { target: { value: "90" } });
    fireEvent.keyDown(field, { key: "Enter" });
    await waitFor(() => expect(onCommit).toHaveBeenCalledWith(90));
    await waitFor(() => expect(field.value).toBe("160"));
  });

  it("keeps the draft when the commit resolves true and the saved value catches up", async () => {
    const { field, onCommit, rerender } = mount();
    fireEvent.change(field, { target: { value: "90" } });
    fireEvent.keyDown(field, { key: "Enter" });
    await waitFor(() => expect(onCommit).toHaveBeenCalled());
    rerender(
      <NumberSetting label="Panel animation" value={90} min={0} max={400} onCommit={onCommit} />,
    );
    expect(field.value).toBe("90");
  });

  it("does not save an out-of-range value on Enter and shows the error instead", async () => {
    const { field, onCommit } = mount();
    fireEvent.change(field, { target: { value: "999" } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(await screen.findByText(/must be between 0 and 400/)).toBeTruthy();
    expect(onCommit).not.toHaveBeenCalled();
    expect(field.value).toBe("999");
  });

  it("does not call onCommit when the value is unchanged", () => {
    const { field, onCommit } = mount();
    fireEvent.keyDown(field, { key: "Enter" });
    fireEvent.blur(field);
    expect(onCommit).not.toHaveBeenCalled();
  });

  it("stays enabled by default so a save in flight never locks the field", () => {
    const { field } = mount();
    expect(field.disabled).toBe(false);
  });
});
