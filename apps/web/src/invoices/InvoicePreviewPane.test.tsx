import { fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { InvoicePreviewPane } from "./InvoicePreviewPane.js";

const noop = () => {};

describe("InvoicePreviewPane", () => {
  it("shows an over-cap warning banner with cap and tracked hours", () => {
    render(
      <MemoryRouter>
        <InvoicePreviewPane
          previewing={false}
          previewUrl={null}
          previewAlert={null}
          overCapWarning={{
            overCapByHours: 6.5,
            trackedHours: 46.5,
            monthlyHourCap: 40,
            clientId: "c0000000-0000-4000-8000-000000000001",
            from: "2026-11-01",
            to: "2026-11-30",
          }}
          previewIframeSrc={(url) => url}
          buttonClass="btn"
          onDownload={noop}
          onFullscreen={noop}
        />
      </MemoryRouter>,
    );

    expect(
      screen.getByText(/Over Monthly Hour Cap by 6\.5 h \(46\.5 \/ 40 h\)/i),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: /Select overflow/i }),
    ).toHaveAttribute(
      "href",
      "/tracker?organize=1&overflowClientId=c0000000-0000-4000-8000-000000000001&overflowFrom=2026-11-01&overflowTo=2026-11-30&overCapByHours=6.5",
    );
  });
  it("reserves preview height with a skeleton while previewing so the layout does not jump", () => {
    const { rerender } = render(
      <MemoryRouter>
        <InvoicePreviewPane
          previewing
          previewUrl={null}
          previewAlert={null}
          previewIframeSrc={(url) => url}
          buttonClass="btn"
          onDownload={noop}
          onFullscreen={noop}
        />
      </MemoryRouter>,
    );

    const skeleton = screen.getByTestId("invoice-preview-skeleton");
    expect(skeleton).toHaveClass("h-[70vh]");
    expect(screen.queryByTitle(/invoice preview/i)).not.toBeInTheDocument();

    rerender(
      <MemoryRouter>
        <InvoicePreviewPane
          previewing={false}
          previewUrl="blob:preview"
          previewAlert={null}
          previewIframeSrc={(url) => url}
          buttonClass="btn"
          onDownload={noop}
          onFullscreen={noop}
        />
      </MemoryRouter>,
    );

    const iframe = screen.getByTitle(/invoice preview/i);
    expect(iframe).toHaveClass("h-[70vh]");
    expect(screen.queryByTestId("invoice-preview-skeleton")).not.toBeInTheDocument();
  });

  it("shows a quiet blocker with a deep link in the preview region", () => {
    render(
      <MemoryRouter>
        <InvoicePreviewPane
          previewing={false}
          previewUrl={null}
          previewAlert={{
            kind: "blocker",
            code: "MISSING_RECIPIENT",
            clientId: "client-1",
          }}
          previewIframeSrc={(url) => url}
          buttonClass="btn"
          onDownload={noop}
          onFullscreen={noop}
        />
      </MemoryRouter>,
    );

    const region = screen.getByRole("region", { name: /invoice preview/i });
    expect(
      screen.getByRole("link", { name: /clients page/i }),
    ).toHaveAttribute("href", "/clients?edit=client-1");
    expect(region).toContainElement(
      screen.getByRole("link", { name: /clients page/i }),
    );
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("shows a quiet overlapping Billing Period warning above the preview PDF", () => {
    render(
      <MemoryRouter>
        <InvoicePreviewPane
          previewing={false}
          previewUrl="blob:preview"
          previewAlert={{
            kind: "plain",
            message:
              "Billing Period overlaps Invoice BAN2026001 (2026-10-25 – 2026-11-21)",
          }}
          previewIframeSrc={(url) => url}
          buttonClass="btn"
          onDownload={noop}
          onFullscreen={noop}
        />
      </MemoryRouter>,
    );

    const region = screen.getByRole("region", { name: /invoice preview/i });
    expect(
      within(region).getByText(/billing period overlaps invoice ban2026001/i),
    ).toBeInTheDocument();
    expect(within(region).getByTitle(/invoice preview/i)).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("offers retry after a transport failure", () => {
    const onRetry = vi.fn();

    render(
      <MemoryRouter>
        <InvoicePreviewPane
          previewing={false}
          previewUrl={null}
          previewAlert={{
            kind: "plain",
            message: "Failed to preview invoice",
            canRetry: true,
          }}
          previewIframeSrc={(url) => url}
          buttonClass="btn"
          onDownload={noop}
          onFullscreen={noop}
          onRetry={onRetry}
        />
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByRole("button", { name: /^retry$/i }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});
