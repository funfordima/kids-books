"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import {
  createPdfExport,
  getPdfDownload,
  type ClientErrorCode
} from "../lib/backend-client";
import { bookPath } from "../lib/book-status";

type Step = "export" | "download";

type Phase =
  | { readonly kind: "idle" }
  | { readonly kind: "busy" }
  | { readonly kind: "started" }
  | { readonly kind: "failed"; readonly code: ClientErrorCode; readonly step: Step };

const RETRYABLE_MESSAGE = "We couldn't prepare the PDF. Please try again.";

const failureMessage = (code: ClientErrorCode, step: Step): string => {
  switch (code) {
    case "conflict":
      return "Your PDF is already being prepared. Try again in a moment.";
    case "validation_error":
      return "This book cannot be exported.";
    case "not_found":
      // A missing export is retryable; a missing book is not.
      return step === "export"
        ? "We couldn't find this book."
        : RETRYABLE_MESSAGE;
    case "forbidden":
      return "An active subscription is needed to download PDFs.";
    default:
      return RETRYABLE_MESSAGE;
  }
};

/** Starts the browser download without keeping the signed URL anywhere. */
const startDownload = (url: string): boolean => {
  let parsed: URL;

  try {
    parsed = new URL(url);
  } catch {
    return false;
  }

  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return false;
  }

  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.rel = "noopener";
  anchor.download = "";
  anchor.hidden = true;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();

  return true;
};

export function DownloadPdfButton({ bookId }: { readonly bookId: string }) {
  const router = useRouter();
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const running = useRef(false);
  const mounted = useRef(false);
  const button = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    mounted.current = true;

    return () => {
      mounted.current = false;
    };
  }, []);

  // A disabled button drops focus. Give it back once the button is enabled
  // again (after the re-render), not while it is still disabled.
  const wasBusy = useRef(false);
  const busyNow = phase.kind === "busy";
  useEffect(() => {
    if (wasBusy.current && !busyNow && document.activeElement === document.body) {
      button.current?.focus();
    }
    wasBusy.current = busyNow;
  }, [busyNow]);

  const fail = (code: ClientErrorCode, step: Step): void => {
    if (code === "unauthorized") {
      router.replace(`/login?returnTo=${encodeURIComponent(bookPath(bookId))}`);
      return;
    }

    setPhase({ kind: "failed", code, step });
  };

  const handleClick = async (): Promise<void> => {
    // Duplicate clicks are ignored while one export is running.
    if (running.current) {
      return;
    }

    running.current = true;
    setPhase({ kind: "busy" });

    try {
      const created = await createPdfExport(bookId);

      if (!mounted.current) {
        return;
      }

      if (!created.ok) {
        fail(created.error.code, "export");
        return;
      }

      // The URL is fetched per click and used at once; it is never kept.
      const download = await getPdfDownload(bookId, created.data.exportId);

      if (!mounted.current) {
        return;
      }

      if (!download.ok) {
        fail(download.error.code, "download");
        return;
      }

      setPhase(
        startDownload(download.data.url)
          ? { kind: "started" }
          : { kind: "failed", code: "unavailable", step: "download" }
      );
    } finally {
      running.current = false;
    }
  };

  const busy = phase.kind === "busy";

  return (
    <div className="download-block">
      <button
        ref={button}
        type="button"
        className="button"
        onClick={() => void handleClick()}
        disabled={busy}
        aria-busy={busy}
      >
        {busy ? "Preparing PDF..." : "Download PDF"}
      </button>

      {busy ? (
        <p role="status">Preparing your PDF, this can take up to a minute.</p>
      ) : null}

      {phase.kind === "started" ? (
        <p role="status">
          Your PDF is ready and the download should start now. If it
          doesn&apos;t, choose Download PDF again.
        </p>
      ) : null}

      {phase.kind === "failed" ? (
        <div role="alert">
          <p>{failureMessage(phase.code, phase.step)}</p>
          {phase.code === "forbidden" ? (
            <Link href="/pricing">See pricing</Link>
          ) : null}
          {phase.code === "not_found" && phase.step === "export" ? (
            <Link href="/library">Back to library</Link>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
