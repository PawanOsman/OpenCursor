import * as React from "react";

interface PdfPage { getViewport(o: { scale: number }): { width: number; height: number }; render(o: { canvasContext: CanvasRenderingContext2D; viewport: unknown; transform?: number[] }): { promise: Promise<void> } }
interface PdfDoc { numPages: number; getPage(n: number): Promise<PdfPage>; destroy(): Promise<void> }
interface PdfLib { GlobalWorkerOptions: { workerSrc: string }; getDocument(o: { data: Uint8Array }): { promise: Promise<PdfDoc> } }

let lib: Promise<PdfLib> | undefined;
/** Load pdf.js on first use: pdf-lib.js, worker included, sits beside the page (built by the desktop build). */
function loadPdfLib(): Promise<PdfLib> {
  lib ??= new Promise<PdfLib>((resolve, reject) => {
    // The bundle's global holds the library under `default`.
    const ready = () => (window as unknown as { __ocPdf?: { default?: PdfLib } }).__ocPdf?.default;
    const found = ready();
    if (found) return resolve(found);
    const script = document.createElement("script");
    script.src = new URL("pdf-lib.js", document.baseURI).href;
    script.onload = () => {
      const loaded = ready();
      if (loaded && !loaded.GlobalWorkerOptions) return reject(new Error("The PDF renderer is not usable."));
      if (!loaded) return reject(new Error("The PDF renderer did not start."));
      // The worker code is part of pdf-lib.js and runs in the page; the name only has to be non-empty.
      loaded.GlobalWorkerOptions.workerSrc = "pdf-lib.js";
      resolve(loaded);
    };
    script.onerror = () => { script.remove(); reject(new Error("The PDF renderer could not be loaded.")); };
    document.head.append(script);
  });
  lib.catch(() => { lib = undefined; });
  return lib;
}

function decode(dataUrl: string): Uint8Array {
  const binary = atob(dataUrl.slice(dataUrl.indexOf(",") + 1));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** A PDF drawn page by page with pdf.js (Chromium's own viewer does not render inside the app's frames). */
export function PdfFrame({ dataUrl, title, className }: { dataUrl: string; title: string; className?: string }) {
  const box = React.useRef<HTMLDivElement>(null);
  const [state, setState] = React.useState<{ status: "loading" | "ready" | "error"; message?: string; pages?: number }>({ status: "loading" });
  React.useEffect(() => {
    const host = box.current;
    if (!host) return;
    let cancelled = false;
    let doc: PdfDoc | undefined;
    host.replaceChildren();
    setState({ status: "loading" });
    (async () => {
      const pdf = await loadPdfLib();
      doc = await pdf.getDocument({ data: decode(dataUrl) }).promise;
      const ratio = window.devicePixelRatio || 1;
      for (let n = 1; n <= doc.numPages && !cancelled; n++) {
        const page = await doc.getPage(n);
        if (cancelled) return;
        const base = page.getViewport({ scale: 1 });
        const width = Math.max(240, host.clientWidth - 24);
        const scale = width / base.width;
        const viewport = page.getViewport({ scale });
        const canvas = document.createElement("canvas");
        canvas.width = Math.floor(viewport.width * ratio);
        canvas.height = Math.floor(viewport.height * ratio);
        canvas.style.width = `${Math.floor(viewport.width)}px`;
        canvas.style.height = `${Math.floor(viewport.height)}px`;
        canvas.setAttribute("aria-label", `${title}, page ${n} of ${doc.numPages}`);
        host.append(canvas);
        const context = canvas.getContext("2d");
        if (!context) throw new Error("The page could not be drawn.");
        await page.render({ canvasContext: context, viewport, transform: ratio === 1 ? undefined : [ratio, 0, 0, ratio, 0, 0] }).promise;
        if (n === 1) setState({ status: "ready", pages: doc.numPages });
      }
      if (!cancelled) setState({ status: "ready", pages: doc.numPages });
    })().catch((error) => { if (!cancelled) setState({ status: "error", message: error instanceof Error ? error.message : String(error) }); });
    return () => { cancelled = true; void doc?.destroy().catch(() => {}); };
  }, [dataUrl, title]);
  return (
    <div className={"dk-pdf" + (className ? ` ${className}` : "")} role="document" aria-label={title}>
      {state.status === "loading" && <div className="dk-pdf-note">Loading PDF…</div>}
      {state.status === "error" && <div className="dk-pdf-note">This PDF could not be shown ({state.message}). Use Open to view it in your PDF reader.</div>}
      <div className="dk-pdf-pages" ref={box} />
    </div>
  );
}
