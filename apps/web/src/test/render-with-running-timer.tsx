import { render } from "@testing-library/react";
import type { ReactElement } from "react";
import { MemoryRouter } from "react-router-dom";
import { RunningTimerProvider } from "../running-timer/RunningTimerProvider.js";

export function renderWithRunningTimer(
  ui: ReactElement,
  options?: { initialEntries?: string[] },
) {
  return render(
    <MemoryRouter initialEntries={options?.initialEntries ?? ["/tracker"]}>
      <RunningTimerProvider>{ui}</RunningTimerProvider>
    </MemoryRouter>,
  );
}
